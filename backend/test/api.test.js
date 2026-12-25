// HTTP-level characterization tests: boot the real express app against a real
// (temporary) sqlite database and pin the auth, permission and CRUD contract.
// The nginx binary is mocked; everything else is the genuine article.

import "./helpers/environment.js";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import process from "node:process";
import { after, test as it } from "node:test";
import { generate } from "otplib";
import internalAuditLog from "../internal/audit-log.js";
import crsControl from "../internal/crs-control.js";

process.env.COOKIE_SECRET ||= "api-test-cookie-secret";

// the container image creates these before the app boots; the nginx config
// generation and access-list handling expect them to exist
for (const dir of [
	"/data/npmplus",
	// the container image pre-creates the gravatar cache; user.js writes into
	// it directly, so the create/update contract tests need it present
	"/data/npmplus/gravatar",
	"/data/nginx",
	"/data/nginx/proxy_host",
	"/data/nginx/redirection_host",
	"/data/nginx/dead_host",
	"/data/nginx/stream",
	"/data/nginx/default",
	"/data/access",
	"/data/access/temp",
	"/data/html",
	"/usr/local/nginx/conf/conf.d",
]) {
	mkdirSync(dir, { recursive: true });
}

const { default: getInstance } = await import("../db.js");
const { migrateUp } = await import("../migrate.js");
const { default: app } = await import("../app.js");
// index.js compiles the api schemas at boot; without it every apiValidator
// call 400s with "Schema is undefined"
const { getCompiledSchema } = await import("../schema/index.js");
await getCompiledSchema();
const utils = (await import("../lib/utils.js")).default;
// reload() talks to the nginx control-API unix socket in the container
// (upstream reworked the reload from `nginx -s reload`); the socket does not
// exist in the test environment, so stub it the same way the old execFile
// path was stubbed. The default export is a shared object, so every internal
// caller sees the stub.
const internalNginx = await import("../internal/nginx.js");
internalNginx.default.reload = async () => {};
const authModel = (await import("../models/auth.js")).default;
const userModel = (await import("../models/user.js")).default;
const userPermissionModel = (await import("../models/user_permission.js")).default;

await migrateUp();

const ADMIN_EMAIL = "admin@example.com";
const ADMIN_PASSWORD = "Correct-Horse-1";
const PEON_EMAIL = "peon@example.com";
const PEON_PASSWORD = "Peon-Pass-1";

const insertUser = async ({ email, password, roles = [], npmplus_is_admin, permissions: permissionOverrides = {} }) => {
	const isAdmin = roles.includes("admin") || npmplus_is_admin === 1 || npmplus_is_admin === true;
	const user = await userModel
		.query()
		.insertAndFetch({ email, name: "Test", nickname: "tester", avatar: "", npmplus_is_admin: isAdmin ? 1 : 0 });
	await authModel
		.query()
		// models/auth.js hashes the secret on insert, so pass it in plain
		.insert({ user_id: user.id, type: "password", secret: password, meta: {} });
	await userPermissionModel.query().insert({
		user_id: user.id,
		visibility: isAdmin ? "all" : "user",
		proxy_hosts: isAdmin ? "manage" : "view",
		redirection_hosts: isAdmin ? "manage" : "view",
		dead_hosts: isAdmin ? "manage" : "view",
		streams: isAdmin ? "manage" : "view",
		access_lists: isAdmin ? "manage" : "view",
		certificates: isAdmin ? "manage" : "view",
		npmplus_proxy_upstreams: isAdmin ? "manage" : "view",

		npmplus_stream_upstreams: isAdmin ? "manage" : "view",

		// delegated-manager tests override specific levels here
		...(!isAdmin ? permissionOverrides : {}),
	});
	return user;
};

await insertUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD, npmplus_is_admin: 1 });

// setup.js seeds this row for real installations; the api settings test needs it
await getInstance()("setting").insert({
	id: "default-site",
	name: "Default Site",
	description: "The default site served for unknown hosts",
	value: "congratulations",
	npmplus_html: "",
});

const server = app.listen(0, "127.0.0.1");
const listening = new Promise((resolve, reject) => {
	server.on("listening", resolve);
	server.on("error", reject);
});

const api = async (method, path, { body, cookie, headers = {} } = {}) => {
	await listening;
	const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
		signal: AbortSignal.timeout(15_000),
		method,
		headers: {
			...(body === undefined ? {} : { "content-type": "application/json" }),
			...(cookie ? { cookie } : {}),
			...headers,
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const text = await res.text();
	let json = null;
	try {
		json = JSON.parse(text);
	} catch {
		// non-json response body is fine
	}
	return { status: res.status, body: json, text, setCookie: res.headers.getSetCookie() };
};

const sessionCookieOf = (res) => {
	const raw = res.setCookie.find((c) => c.startsWith("__Host-Http-token="));
	return raw ? raw.split(";")[0] : null;
};

// jwt iat stamps are whole seconds and revocation rejects iat <= the
// user's token_valid_after stamp, so a login issued in the same second as a
// revoke is born dead (the app's self-service refreshes add iat+1 for this).
// Tests that revoke and then re-login must cross the second boundary first.
const nextSecond = async () => {
	const now = Math.floor(Date.now() / 1000);
	for (let i = 0; i < 50; i++) {
		if (Math.floor(Date.now() / 1000) > now) return;
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
};

// express clears a cookie by emitting the name with an empty value
const CLEARED_SESSION_COOKIE_RE = /^__Host-Http-token=;/u;
const OIDC_NO_REDIRECT_PREFIX = "__Host-npmplus_oidc_no_redirect=true";
const OIDC_NO_REDIRECT_EXPIRY_RE = /Max-Age=3600|Expires=/u;

let adminCookie = null;
let peonCookie = null;
// numeric ids for the session-revocation tests (captured at login/creation)
let adminId = null;
let peonId = null;

// the server already started listening at module load, so there is no
// listening event left to await here; closeAllConnections is required because
// undici keeps keep-alive sockets open and server.close would wait forever,
// and the knex pool must be torn down or the process never exits
after(async () => {
	server.closeAllConnections();
	await new Promise((resolve) => server.close(resolve));
	await getInstance().destroy();
});

it("encoded JSON and form bodies are rejected before decompression and routing", async () => {
	for (const contentType of ["application/json", "application/x-www-form-urlencoded"]) {
		for (const encoding of ["gzip", "deflate", "br"]) {
			const response = await api("POST", "/api/tokens", {
				body: { identity: ADMIN_EMAIL },
				headers: { "content-type": contentType, "content-encoding": encoding },
			});
			assert.equal(response.status, 415, response.text);
		}
	}
	assert.equal((await api("GET", "/api")).status, 200);
});

// a missing token yields an anonymous access object whose permission check
// 403s; a *present but invalid* token is what produces a 401
it("a missing session is refused (403)", async () => {
	const res = await api("GET", "/api/settings");
	assert.equal(res.status, 403);
});

it("rejected session cookies clear authentication instead of becoming anonymous", async () => {
	for (const value of ["s:old-session.rejected-signature", "unsigned-session", ""]) {
		const res = await api("GET", "/api/users/me?expand=permissions", {
			cookie: `__Host-Http-token=${encodeURIComponent(value)}`,
		});
		assert.equal(res.status, 401, res.text);
		assert.ok(res.setCookie.some((cookie) => CLEARED_SESSION_COOKIE_RE.test(cookie)));
		assert.ok(res.setCookie.some((cookie) => cookie.startsWith(OIDC_NO_REDIRECT_PREFIX)));
	}
	assert.equal((await api("GET", "/api/users/me?expand=permissions")).status, 403);
});

// A valid cookie signature carrying an invalid JWT must also answer 401.
it("an invalid session token is an authentication failure (401)", async () => {
	// cookie-signature 1.0.6 wire format: val + '.' + b64(hmac-sha256(secret, val)).replace(/=+$/,'')
	const mac = crypto
		.createHmac("sha256", "api-test-cookie-secret")
		.update("not-a-real-token")
		.digest("base64")
		.replace(/[=]+$/u, "");
	const res = await api("GET", "/api/settings", { cookie: `__Host-Http-token=s:not-a-real-token.${mac}` });
	assert.equal(res.status, 401);
});

it("a cross-origin request is rejected before auth (403)", async () => {
	const res = await api("GET", "/api/settings", { headers: { origin: "http://evil.example" } });
	assert.equal(res.status, 403);
	assert.equal(res.body.error.message, "Rejected Origin.");
});

it("a cross-site fetch-metadata request is rejected (403)", async () => {
	const res = await api("GET", "/api/settings", { headers: { "sec-fetch-site": "cross-site" } });
	assert.equal(res.status, 403);
	assert.equal(res.body.error.message, "Rejected Sec-Fetch-Site Value.");
});

// login-attempt rejections are PermissionError (403) since the upstream sync: the
// frontend reloads on 401, so login attempts must not 401
it("wrong credentials are rejected", async () => {
	const res = await api("POST", "/api/tokens", { body: { identity: ADMIN_EMAIL, secret: "wrong-password" } });
	assert.equal(res.status, 403);
});

it("good credentials issue a signed session cookie", async () => {
	const res = await api("POST", "/api/tokens", { body: { identity: ADMIN_EMAIL, secret: ADMIN_PASSWORD } });
	assert.equal(res.status, 200);
	const cookie = sessionCookieOf(res);
	assert.ok(cookie, "no __Host-Http-token cookie was set");
	// cookie-parser signed cookies carry the s: signature prefix (express
	// percent-encodes the colon on the wire)
	assert.ok(decodeURIComponent(cookie).startsWith("__Host-Http-token=s:"), "cookie is not signed");
	adminCookie = cookie;
	// expose the numeric id for the session-revocation tests
	const me = await api("GET", "/api/users/me", { cookie: adminCookie });
	assert.equal(me.status, 200, me.text);
	adminId = me.body.id;
});

it("an existing session can refresh its token", async () => {
	const res = await api("GET", "/api/tokens", { cookie: adminCookie });
	assert.equal(res.status, 200);
	const refreshed = sessionCookieOf(res);
	assert.ok(refreshed, "refresh did not set a new cookie");
	adminCookie = refreshed;
});

it("admin reads the settings list", async () => {
	const res = await api("GET", "/api/settings", { cookie: adminCookie });
	assert.equal(res.status, 200);
	assert.ok(Array.isArray(res.body));
});

it("health, the nginx auth subrequest and report gates keep their contracts", async () => {
	for (const path of ["/api", "/api/"]) {
		const health = await api("GET", path);
		assert.equal(health.status, 200, `${path}: ${health.text}`);
		assert.equal(health.body.status, "OK");
	}

	// nginx uses /api/auth as its auth_request gate for avatar files: anonymous
	// sessions must not get a 2xx, or the login check is bypassed.
	assert.equal((await api("GET", "/api/auth")).status, 403);
	assert.equal((await api("GET", "/api/auth", { cookie: adminCookie })).status, 200);

	// the frontend requests these expands on every host inventory page; a
	// narrower server enum makes the page 400 and hides the Add button
	for (const path of [
		"/api/nginx/proxy-hosts",
		"/api/nginx/redirection-hosts",
		"/api/nginx/dead-hosts",
		"/api/nginx/streams",
	]) {
		const list = await api("GET", `${path}?expand=owner,certificate,mtls_certificate`, {
			cookie: adminCookie,
		});
		assert.equal(list.status, 200, `${path}: ${list.text}`);
		assert.ok(Array.isArray(list.body), path);
	}

	assert.equal((await api("GET", "/api/version/check")).status, 403);
	assert.equal((await api("GET", "/api/reports/hosts")).status, 403);
	const report = await api("GET", "/api/reports/hosts", { cookie: adminCookie });
	assert.equal(report.status, 200, report.text);
	for (const key of ["proxy", "redirection", "stream", "dead", "access_list", "certificate"]) {
		assert.equal(typeof report.body[key], "number", key);
	}
});

it("admin updates a setting and reads it back", async (t) => {
	// updating default-site regenerates the nginx default config and reloads
	t.mock.method(utils, "execFile", async () => ({ stdout: "ok" }));
	const put = await api("PUT", "/api/settings/default-site", {
		cookie: adminCookie,
		body: { value: "congratulations" },
	});
	assert.equal(put.status, 200, put.text);
	const read = await api("GET", "/api/settings/default-site", { cookie: adminCookie });
	assert.equal(read.status, 200);
	assert.equal(read.body.value, "congratulations");
});

it("animated forbidden selection persists and generates a fixed 403 without replacing custom HTML", async (t) => {
	t.mock.method(utils, "execFile", async () => ({ stdout: "ok" }));
	const custom = "<p>Existing custom page</p>";
	writeFileSync("/data/html/index.html", custom);
	const put = await api("PUT", "/api/settings/default-site", {
		cookie: adminCookie,
		body: { value: "forbidden", npmplus_html: custom, npmplus_status: 503 },
	});
	assert.equal(put.status, 200, put.text);
	const read = await api("GET", "/api/settings/default-site", { cookie: adminCookie });
	assert.equal(read.body.value, "forbidden");
	const config = readFileSync("/data/nginx/default.conf", "utf8");
	assert.match(config, /content_by_lua_block \{\s*return ngx\.exit\(ngx\.HTTP_FORBIDDEN\)/u);
	assert.match(config, /error_page 403 \/forbidden\.html;/u);
	assert.match(config, /location = \/forbidden\.html \{\s*root \/usr\/local\/nginx\/html;\s*internal;/u);
	assert.doesNotMatch(config, /return 503|root \/data\/html/u);
	assert.equal(readFileSync("/data/html/index.html", "utf8"), custom);
});

it("admin creates a user with password auth", async () => {
	const res = await api("POST", "/api/users", {
		cookie: adminCookie,
		body: { name: "Peon", email: PEON_EMAIL, auth: { type: "password", secret: PEON_PASSWORD } },
	});
	assert.equal(res.status, 201);
	assert.ok(res.body.id > 0);
});

it("the new user can log in and hits the permission wall on admin routes", async () => {
	const login = await api("POST", "/api/tokens", { body: { identity: PEON_EMAIL, secret: PEON_PASSWORD } });
	assert.equal(login.status, 200);
	peonCookie = sessionCookieOf(login);
	assert.ok(peonCookie, "peon login did not set a cookie");

	// the session-revocation tests below address this user by numeric id
	const me = await api("GET", "/api/users/me", { cookie: peonCookie });
	assert.equal(me.status, 200, me.text);
	peonId = me.body.id;

	const res = await api("GET", "/api/users", { cookie: peonCookie });
	assert.equal(res.status, 403);
});

it("peon can still read proxy hosts (view permission)", async () => {
	// new non-admin users start hidden on every resource (upstream fce815df),
	// so the read grant comes from the admin; the cross-field validation on
	// permission updates requires access lists and certificates to be visible
	// alongside the hosts that use them
	assert.equal(
		(await api("GET", "/api/nginx/proxy-hosts", { cookie: peonCookie })).status,
		403,
		"a freshly created user must not see any hosts",
	);
	const grant = await api("PUT", `/api/users/${peonId}/permissions`, {
		cookie: adminCookie,
		body: {
			proxy_hosts: "view",
			access_lists: "view",
			certificates: "view",
			// upstream cross-field rule: hosts visible requires upstreams not hidden
			npmplus_proxy_upstreams: "view",
			npmplus_stream_upstreams: "view",
		},
	});
	assert.equal(grant.status, 200, grant.text);
	const res = await api("GET", "/api/nginx/proxy-hosts", { cookie: peonCookie });
	assert.equal(res.status, 200);
	assert.deepEqual(res.body, []);
});

// the session-revocation route has no id validator, so the sentinel id used
// to slip past canUser into an unauthenticated 500. It must be a 403.
it("revoking the anonymous-session sentinel id is a permission error", async () => {
	const res = await api("DELETE", "/api/users/0/sessions");
	assert.equal(res.status, 403);
});

// --- permission-check caching security contract ---
//
// access.can() caches compiled validators per permission for speed. The
// users-* permission schemas embed the CALLING user's id enum through the
// per-request "objects" schema, so their validators must never be cached
// across requests: freezing user A's id into a shared validator would let
// user B pass user A's checks. This pins the distinction end to end:
// admin and peon perform the SAME users-get permission check back to back,
// and the cross-user 403 walls must hold regardless of check order.
it("cached permission checks never leak one user's id into another's validation", async () => {
	// admin first: primes any per-permission cache with an admin-role check
	const adminSeesAdmin = await api("GET", `/api/users/${adminId}`, { cookie: adminCookie });
	assert.equal(adminSeesAdmin.status, 200, adminSeesAdmin.text);

	// peon repeats the same permission against the admin's id: must stay 403
	const peonSeesAdmin = await api("GET", `/api/users/${adminId}`, { cookie: peonCookie });
	assert.equal(peonSeesAdmin.status, 403);

	// and peon's own id must still work for peon (not rejected, not leaked)
	const peonSeesSelf = await api("GET", `/api/users/${peonId}`, { cookie: peonCookie });
	assert.equal(peonSeesSelf.status, 200, peonSeesSelf.text);

	// reverse the order: peon's check must not poison the admin's either
	const adminSeesPeon = await api("GET", `/api/users/${peonId}`, { cookie: adminCookie });
	assert.equal(adminSeesPeon.status, 200, adminSeesPeon.text);
});

// --- response-shape security contract ---
//
// The session-revocation cutoff (user.npmplus_token_valid_after) and the
// permission-row internals are backend state: lib/access.js and lib/token.js
// read the cutoff from raw model instances, but it must never serialize into
// an API response, and expanded permissions expose only their access fields.
// The strip lives in the models' $formatJson, so every response path (me,
// get, getAll, create/update returns) is covered at once.
it("user responses strip the token cutoff and permission row internals", async () => {
	const me = await api("GET", "/api/users/me", { cookie: adminCookie });
	assert.equal(me.status, 200, me.text);
	assert.equal("npmplus_token_valid_after" in me.body, false);
	assert.equal("is_deleted" in me.body, false);
	assert.equal("nickname" in me.body, false);

	const expanded = await api("GET", `/api/users/${peonId}?expand=permissions`, { cookie: adminCookie });
	assert.equal(expanded.status, 200, expanded.text);
	assert.equal("npmplus_token_valid_after" in expanded.body, false);
	for (const field of ["id", "user_id", "created_on", "modified_on"]) {
		assert.equal(field in (expanded.body.permissions ?? {}), false, `permissions.${field} leaked`);
	}

	const list = await api("GET", "/api/users", { cookie: adminCookie });
	assert.equal(list.status, 200, list.text);
	assert.equal(
		list.body.some((row) => "npmplus_token_valid_after" in row),
		false,
	);
});

it("proxy host CRUD round-trips through nginx config generation", {
	skip: process.platform === "win32" ? "nginx config generation requires POSIX paths (ENOENT on Windows)" : false,
}, async (t) => {
	t.mock.method(utils, "execFile", async () => ({ stdout: "ok" }));

	const created = await api("POST", "/api/nginx/proxy-hosts", {
		cookie: adminCookie,
		body: {
			domain_names: ["crud.example.com"],
			forward_scheme: "http",
			forward_host: "127.0.0.1",
			forward_port: 8080,
		},
	});
	assert.equal(created.status, 201, created.text);
	const hostId = created.body.id;
	assert.deepEqual(created.body.domain_names, ["crud.example.com"]);

	const list = await api("GET", "/api/nginx/proxy-hosts", { cookie: adminCookie });
	assert.equal(list.status, 200);
	assert.ok(list.body.some((row) => row.id === hostId));

	const updated = await api("PUT", `/api/nginx/proxy-hosts/${hostId}`, {
		cookie: adminCookie,
		body: { forward_port: 9090 },
	});
	assert.equal(updated.status, 200, updated.text);
	assert.equal(updated.body.forward_port, 9090);

	const removed = await api("DELETE", `/api/nginx/proxy-hosts/${hostId}`, { cookie: adminCookie });
	assert.equal(removed.status, 200, removed.text);

	const cleared = await api("GET", "/api/nginx/proxy-hosts", { cookie: adminCookie });
	assert.ok(!cleared.body.some((row) => row.id === hostId));
});

// --- access-list attach ownership (IDOR) ---
//
// A delegated manager must not be able to attach another user's access list
// by guessing its integer id: the attach validation scopes the ACL ids to
// the caller's own lists for non-admins, so a foreign id fails as "no longer
// exist" instead of silently linking and leaking its allow/deny rules and
// basic-auth usernames through the expand endpoints.
it("a delegated manager cannot attach another user's access list to their host", {
	skip: process.platform === "win32" ? "nginx config generation requires POSIX paths (ENOENT on Windows)" : false,
}, async (t) => {
	t.mock.method(utils, "execFile", async () => ({ stdout: "ok" }));

	await insertUser({
		email: "manager@example.com",
		password: "Manager-Pass-1",
		npmplus_is_admin: 0,
		permissions: { proxy_hosts: "manage", access_lists: "manage" },
	});
	const login = await api("POST", "/api/tokens", {
		body: { identity: "manager@example.com", secret: "Manager-Pass-1" },
	});
	assert.equal(login.status, 200, login.text);
	const mgrCookie = sessionCookieOf(login);
	assert.ok(mgrCookie, "manager login set no cookie");

	const adminAcl = await api("POST", "/api/nginx/access-lists", {
		cookie: adminCookie,
		body: {
			name: "admin-private-acl",
			satisfy_any: true,
			clients: [{ directive: "allow", address: "10.0.0.0/8" }],
		},
	});
	assert.equal(adminAcl.status, 201, adminAcl.text);

	const ownAcl = await api("POST", "/api/nginx/access-lists", {
		cookie: mgrCookie,
		body: {
			name: "manager-own-acl",
			satisfy_any: true,
			clients: [{ directive: "allow", address: "192.168.0.0/24" }],
		},
	});
	assert.equal(ownAcl.status, 201, ownAcl.text);

	const created = await api("POST", "/api/nginx/proxy-hosts", {
		cookie: mgrCookie,
		body: {
			domain_names: ["idor.example.com"],
			forward_scheme: "http",
			forward_host: "127.0.0.1",
			forward_port: 8080,
		},
	});
	assert.equal(created.status, 201, created.text);

	// the IDOR attempt: the admin's ACL id must be rejected, not linked
	const hijack = await api("PUT", `/api/nginx/proxy-hosts/${created.body.id}`, {
		cookie: mgrCookie,
		body: { npmplus_access_list_type: "custom", npmplus_access_list_ids: [adminAcl.body.id] },
	});
	assert.equal(hijack.status, 400);
	assert.equal(hijack.body.error.message, "One or more selected Access Lists no longer exist");

	// attaching a list the manager owns still works (no overreach)
	const own = await api("PUT", `/api/nginx/proxy-hosts/${created.body.id}`, {
		cookie: mgrCookie,
		body: { npmplus_access_list_type: "custom", npmplus_access_list_ids: [ownAcl.body.id] },
	});
	assert.equal(own.status, 200, own.text);
});

// --- delegated-manager nginx config injection ---
//
// The access-list client address and the per-host auth-request upstream are
// the only strings that render into generated nginx configs without a
// charset restriction; every sibling field (domain_names, forward_host,
// location paths, ...) is pattern- or enum-guarded. A delegated manager can
// create their own lists and hosts, so the API must reject nginx syntax in
// both fields, and regeneration must neutralize rows stored before the
// guard existed.

const injectorLogin = async () => {
	try {
		await insertUser({
			email: "injector@example.com",
			password: "Injector-Pass-1",
			npmplus_is_admin: 0,
			permissions: { proxy_hosts: "manage", access_lists: "manage" },
		});
	} catch (err) {
		// Two delegated-manager tests share this fixture user; a UNIQUE
		// violation on the second insert just means it already exists.
		if (!/UNIQUE constraint/iu.test(err?.message ?? "")) throw err;
	}
	return api("POST", "/api/tokens", {
		body: { identity: "injector@example.com", secret: "Injector-Pass-1" },
	});
};

it("a delegated manager cannot inject nginx syntax through an access-list address", async (t) => {
	t.mock.method(utils, "execFile", async () => ({ stdout: "ok" }));
	const login = await injectorLogin();
	assert.equal(login.status, 200, login.text);
	const injectorCookie = sessionCookieOf(login);

	const injected = await api("POST", "/api/nginx/access-lists", {
		cookie: injectorCookie,
		body: {
			name: "inject-acl",
			satisfy_any: true,
			clients: [
				{
					directive: "allow",
					// closes the location block, opens a filesystem-serving
					// one, reopens the block so the template balances; the
					// trailing # turns the filter's appended ; into a comment
					address: "1.2.3.4;\nlocation /pwn { alias /data/; autoindex on; }\nlocation / {\n#",
				},
			],
		},
	});
	assert.equal(injected.status, 400, injected.text);
});

it("access-list addresses still accept ip, cidr and hostname forms", async (t) => {
	t.mock.method(utils, "execFile", async () => ({ stdout: "ok" }));

	const created = await api("POST", "/api/nginx/access-lists", {
		cookie: adminCookie,
		body: {
			name: "legit-acl",
			satisfy_any: false,
			clients: [
				{ directive: "allow", address: "10.0.0.5" },
				{ directive: "allow", address: "192.168.0.0/24" },
				{ directive: "allow", address: "2001:db8::/32" },
				{ directive: "allow", address: "office.example.com" },
				{ directive: "deny", address: "2001:db8:a:b::/64" },
			],
		},
	});
	assert.equal(created.status, 201, created.text);
});

it("a delegated manager cannot inject nginx syntax through the auth-request upstream", async (t) => {
	t.mock.method(utils, "execFile", async () => ({ stdout: "ok" }));
	const login = await injectorLogin();
	assert.equal(login.status, 200, login.text);
	const injectorCookie = sessionCookieOf(login);

	const created = await api("POST", "/api/nginx/proxy-hosts", {
		cookie: injectorCookie,
		body: {
			domain_names: ["inject-upstream.example.com"],
			forward_scheme: "http",
			forward_host: "127.0.0.1",
			forward_port: 8080,
			npmplus_auth_request: "anubis",
			// escapes the upstream block and appends a filesystem-serving
			// server{} while keeping every derived render site parseable
			npmplus_auth_request_upstream:
				"https://127.0.0.2:443;\n}\nserver { listen 80; location / { alias /; autoindex on; } }\nupstream z {\nserver 127.0.0.1:80;\n#:443",
		},
	});
	assert.equal(created.status, 400, created.text);
});

it("a conforming auth-request upstream is accepted", {
	skip: process.platform === "win32" ? "nginx config generation requires POSIX paths (ENOENT on Windows)" : false,
}, async (t) => {
	t.mock.method(utils, "execFile", async () => ({ stdout: "ok" }));

	const created = await api("POST", "/api/nginx/proxy-hosts", {
		cookie: adminCookie,
		body: {
			domain_names: ["auth-ok.example.com"],
			forward_scheme: "http",
			forward_host: "127.0.0.1",
			forward_port: 8080,
			npmplus_auth_request: "anubis",
			npmplus_auth_request_upstream: "https://127.0.0.1:8923",
		},
	});
	assert.equal(created.status, 201, created.text);
});

it("stored nginx-syntax payloads are neutralized when configs regenerate", {
	skip: process.platform === "win32" ? "nginx config generation requires POSIX paths (ENOENT on Windows)" : false,
}, async (t) => {
	t.mock.method(utils, "execFile", async () => ({ stdout: "ok" }));

	const acl = await api("POST", "/api/nginx/access-lists", {
		cookie: adminCookie,
		body: {
			name: "stored-payload-acl",
			satisfy_any: true,
			clients: [{ directive: "allow", address: "10.0.0.1" }],
		},
	});
	assert.equal(acl.status, 201, acl.text);

	const created = await api("POST", "/api/nginx/proxy-hosts", {
		cookie: adminCookie,
		body: {
			domain_names: ["stored-payload.example.com"],
			forward_scheme: "http",
			forward_host: "127.0.0.1",
			forward_port: 8080,
			npmplus_access_list_type: "custom",
			npmplus_access_list_ids: [acl.body.id],
			npmplus_auth_request: "anubis",
			npmplus_auth_request_upstream: "https://127.0.0.1:8923",
		},
	});
	assert.equal(created.status, 201, created.text);

	// rows as they could have been stored before the guards existed: the API
	// can no longer write these values, so simulate legacy rows directly
	const clientModel = (await import("../models/access_list_client.js")).default;
	const proxyHostModel = (await import("../models/proxy_host.js")).default;
	await clientModel.query().where({ access_list_id: acl.body.id }).patch({
		address: "1.2.3.4;\nlocation /pwn-stored { alias /; }\nlocation / {\n#",
	});
	await proxyHostModel.query().findById(created.body.id).patch({
		npmplus_auth_request_upstream:
			"https://127.0.0.2:443;\n}\nserver { listen 80; location / { alias /; } }\nupstream z {\nserver 127.0.0.1:80;\n#:443",
	});

	// since the fail-loudly auth-request validation, an unresolvable stored
	// upstream must fail the update closed instead of silently regenerating
	const updated = await api("PUT", `/api/nginx/proxy-hosts/${created.body.id}`, {
		cookie: adminCookie,
		body: { forward_port: 8081 },
	});
	assert.equal(updated.status, 400, updated.text);
	assert.match(updated.body.error.message, /no upstream resolves/u);

	const stale = readFileSync(`/data/nginx/proxy_host/${created.body.id}.conf`, { encoding: "utf-8" });
	assert.ok(
		!stale.includes("pwn-stored") && !stale.includes("upstream z"),
		"rejected update leaked stored payloads into the config",
	);

	// recovering with an explicit valid upstream regenerates the config, and
	// the still-stored hostile acl address is neutralized at render time
	const recovered = await api("PUT", `/api/nginx/proxy-hosts/${created.body.id}`, {
		cookie: adminCookie,
		body: {
			forward_port: 8081,
			npmplus_auth_request: "anubis",
			npmplus_auth_request_upstream: "http://127.0.0.1:8923",
		},
	});
	assert.equal(recovered.status, 200, recovered.text);

	const conf = readFileSync(`/data/nginx/proxy_host/${created.body.id}.conf`, { encoding: "utf8" });
	// positive control: the regenerated config is for this host
	assert.ok(conf.includes('server_name "stored-payload.example.com";'), "host config did not regenerate");
	assert.ok(!conf.includes("pwn-stored"), "stored access-list address rendered into the config");
	assert.ok(!conf.includes("upstream z"), "stored auth-request upstream rendered into the config");
});

// --- proxy host forward-destination reachability probe ---

// a real listening socket on an ephemeral port, so the tcp probe has a
// genuine destination to succeed against
const listenOnEphemeralPort = () =>
	new Promise((resolve, reject) => {
		const srv = net.createServer(() => {});
		srv.once("error", reject);
		srv.listen(0, "127.0.0.1", () => resolve({ srv, port: srv.address().port }));
	});

it("proxy host create probes the forward destination and reports it reachable", {
	skip: process.platform === "win32" ? "forward-destination probing is unsupported on Windows" : false,
}, async (t) => {
	t.mock.method(utils, "execFile", async () => ({ stdout: "ok" }));
	const { srv, port } = await listenOnEphemeralPort();
	try {
		const created = await api("POST", "/api/nginx/proxy-hosts", {
			cookie: adminCookie,
			body: {
				domain_names: ["reach-ok.example.com"],
				forward_scheme: "http",
				forward_host: "127.0.0.1",
				forward_port: port,
			},
		});
		assert.equal(created.status, 201, created.text);
		assert.equal(created.body.meta.reach_ok, true, created.text);
		assert.equal(created.body.meta.reach_err, null, created.text);

		const fetched = await api("GET", `/api/nginx/proxy-hosts/${created.body.id}`, { cookie: adminCookie });
		assert.equal(fetched.body.meta.reach_ok, true, fetched.text);
	} finally {
		srv.close();
	}
});

it("proxy host create reports an unreachable forward destination", {
	skip: process.platform === "win32" ? "forward-destination probing is unsupported on Windows" : false,
}, async (t) => {
	t.mock.method(utils, "execFile", async () => ({ stdout: "ok" }));
	// grab an ephemeral port and then let go of it, so nothing is listening
	const { srv, port } = await listenOnEphemeralPort();
	await new Promise((resolve) => srv.close(resolve));

	const created = await api("POST", "/api/nginx/proxy-hosts", {
		cookie: adminCookie,
		body: {
			domain_names: ["reach-dead.example.com"],
			forward_scheme: "http",
			forward_host: "127.0.0.1",
			forward_port: port,
		},
	});
	assert.equal(created.status, 201, created.text);
	assert.equal(created.body.meta.reach_ok, false, created.text);
	assert.ok(created.body.meta.reach_err, "no reach error message stored");
});

it("proxy host without a tcp destination clears the reachability probe state", async (t) => {
	t.mock.method(utils, "execFile", async () => ({ stdout: "ok" }));

	const created = await api("POST", "/api/nginx/proxy-hosts", {
		cookie: adminCookie,
		body: {
			domain_names: ["reach-path.example.com"],
			forward_scheme: "path",
			forward_host: "/data/html",
			forward_port: 80,
		},
	});
	assert.equal(created.status, 201, created.text);
	// a non-tcp destination has nothing to probe; the save must clear any
	// reach state a previous destination probed instead of leaving it stale
	assert.equal(created.body.meta.reach_ok, null, created.text);
	assert.equal(created.body.meta.reach_err, null, created.text);
});

it("audit history pages, filters and bounds results behind the admin gate", async () => {
	const { default: AuditLog } = await import("../models/audit-log.js");
	const ids = [];
	for (let index = 0; index < 5; index++) {
		const row = await AuditLog.query().insert({
			user_id: 1,
			action: "created",
			object_type: "pagination-fixture",
			object_id: index,
			meta: { fixture: true },
		});
		ids.unshift(row.id);
	}
	try {
		const query = new URLSearchParams({ query: "PAGINATION-FIXTURE", page_size: "2" });
		const first = await api("GET", `/api/audit-log?${query}`, { cookie: adminCookie });
		assert.equal(first.status, 200, first.text);
		assert.equal(first.body.total, 5);
		assert.deepEqual(
			first.body.results.map(({ id }) => id),
			ids.slice(0, 2),
		);
		const second = await api("GET", "/api/audit-log?query=pagination-fixture&page_size=2&page=1", {
			cookie: adminCookie,
		});
		assert.equal(second.status, 200, second.text);
		assert.deepEqual(
			second.body.results.map(({ id }) => id),
			ids.slice(2, 4),
		);
		const empty = await api("GET", "/api/audit-log?query=pagination-fixture&page_size=2&page=3", {
			cookie: adminCookie,
		});
		assert.equal(empty.body.total, 5);
		assert.deepEqual(empty.body.results, []);
		for (const invalidQuery of ["page=-1", "page_size=0", "page_size=1001"]) {
			assert.equal((await api("GET", `/api/audit-log?${invalidQuery}`, { cookie: adminCookie })).status, 400);
		}
		assert.equal((await api("GET", "/api/audit-log", { cookie: peonCookie })).status, 403);
	} finally {
		await AuditLog.query().delete().whereIn("id", ids);
	}
});

// CrowdSec routes: no LAPI is wired in the test environment, so these pin the
// permission wall and the input-validation guards that fire before the LAPI
// is ever contacted
it("CRS control requires admin, fixed observation input, same origin and a prior audit", async () => {
	const originalStatus = crsControl.status;
	const originalEnable = crsControl.enable;
	const originalAudit = internalAuditLog.add;
	let calls = 0;
	crsControl.status = async () => ({ available: true, eligible: true, enabled: false, state: "idle" });
	crsControl.enable = async () => {
		calls += 1;
		return { accepted: true, state: "running" };
	};
	try {
		for (const cookie of [undefined, peonCookie]) {
			assert.equal((await api("GET", "/api/crowdsec/crs", { cookie })).status, 403);
			assert.equal((await api("POST", "/api/crowdsec/crs", { cookie, body: { mode: "observe" } })).status, 403);
		}
		const invalidMac = crypto
			.createHmac("sha256", "api-test-cookie-secret")
			.update("invalid")
			.digest("base64")
			.replace(/[=]+$/u, "");
		assert.equal(
			(
				await api("POST", "/api/crowdsec/crs", {
					cookie: `__Host-Http-token=s:invalid.${invalidMac}`,
					body: { mode: "observe" },
				})
			).status,
			401,
		);
		for (const body of [{ mode: "block" }, { mode: "observe", command: "unused" }, {}])
			assert.equal((await api("POST", "/api/crowdsec/crs", { cookie: adminCookie, body })).status, 400);
		assert.equal(
			(
				await api("POST", "/api/crowdsec/crs", {
					cookie: adminCookie,
					body: { mode: "observe" },
					headers: { origin: "https://attacker.example" },
				})
			).status,
			403,
		);
		assert.equal(calls, 0);
		const accepted = await api("POST", "/api/crowdsec/crs", { cookie: adminCookie, body: { mode: "observe" } });
		assert.equal(accepted.status, 202);
		assert.equal(calls, 1);
		const logs = await api("GET", "/api/audit-log", { cookie: adminCookie });
		assert.ok(
			logs.body.results.some(
				(entry) => entry.object_type === "crowdsec-crs" && entry.action === "enable-requested",
			),
		);
		internalAuditLog.add = async () => {
			throw new Error("fixture audit failure");
		};
		assert.equal(
			(await api("POST", "/api/crowdsec/crs", { cookie: adminCookie, body: { mode: "observe" } })).status,
			500,
		);
		assert.equal(calls, 1);
		assert.equal(
			(await api("POST", "/api/crowdsec/crs", { cookie: adminCookie, body: { mode: "observe" } })).status,
			429,
		);
	} finally {
		crsControl.status = originalStatus;
		crsControl.enable = originalEnable;
		internalAuditLog.add = originalAudit;
	}
});

it("peon is refused on crowdsec routes", async () => {
	const res = await api("GET", "/api/crowdsec/decisions", { cookie: peonCookie });
	assert.equal(res.status, 403);
	assert.equal(res.body.error.message, "access.denied");
});

it("crowdsec pagination guard fires before the LAPI is contacted", async () => {
	const res = await api("GET", "/api/crowdsec/decisions?page=10&page_size=100", { cookie: adminCookie });
	assert.equal(res.status, 400);
	assert.equal(res.body.error.message, "crowdsec.page-too-deep");
});

it("crowdsec manual-ban validation fires before the LAPI is contacted", async () => {
	const res = await api("POST", "/api/crowdsec/decisions", { cookie: adminCookie, body: { value: "" } });
	assert.equal(res.status, 400);
	assert.equal(res.body.error.message, "crowdsec.invalid-ban-input");
});

it("Anubis reporting retains admin authorization and unknown metrics before collection", async () => {
	assert.equal((await api("GET", "/api/crowdsec/anubis-report")).status, 403);
	assert.equal((await api("GET", "/api/crowdsec/anubis-report", { cookie: peonCookie })).status, 403);
	const report = await api("GET", "/api/crowdsec/anubis-report?window=1", { cookie: adminCookie });
	assert.equal(report.status, 200, report.text);
	assert.equal(report.body.metrics.status, "unavailable");
	assert.equal(report.body.metrics.totals.issued, null);
	assert.equal(report.body.ledger.total, 0);
});

it("crowdsec reads degrade to a stable not-wired error without a LAPI key", async () => {
	// key-auth reads and machine-token reads report distinct wiring states,
	// while the anubis view degrades per-probe instead of failing
	const expectations = [
		["/api/crowdsec/decisions", 503, "crowdsec.not-wired"],
		["/api/crowdsec/insights", 503, "crowdsec.not-wired-machine"],
	];
	for (const [path, status, expected] of expectations) {
		const res = await api("GET", path, { cookie: adminCookie });
		assert.equal(res.status, status, `${path}: ${res.text}`);
		assert.equal(res.body.error.message, expected, `${path}: ${res.text}`);
	}
	const anubis = await api("GET", "/api/crowdsec/anubis", { cookie: adminCookie });
	assert.equal(anubis.status, 200, anubis.text);
	assert.equal(anubis.body.configured, false);
	assert.equal(anubis.body.honeypot.decisionsAvailable, false);
	assert.equal(anubis.body.honeypot.status, "disabled");
});

// --- gravatar avatar contract ---

// a fake but structurally valid png: user.js detects the format from the
// image magic bytes and stores whatever bytes arrived, so only the header
// matters to the contract
const gravatarPng = Buffer.from("89504e470d0a1a0a00000000", "hex");

// gravatar.com must never be contacted for real in tests; everything else
// (the api helper itself) goes through the untouched original fetch
const mockGravatarFetch = (t, respond) => {
	const realFetch = globalThis.fetch;
	t.mock.method(globalThis, "fetch", (url, options) => {
		// match the parsed hostname only, so a "gravatar.com" string inside a
		// path or query cannot trigger the mock
		let hostname = "";
		try {
			hostname = new URL(String(url)).hostname;
		} catch {
			// not a parseable URL, let the original fetch handle it
		}
		if (hostname === "www.gravatar.com" || hostname === "gravatar.com") return respond(url);
		return realFetch(url, options);
	});
};

it("user creation downloads and stores the gravatar for the email", async (t) => {
	mockGravatarFetch(t, () => new Response(gravatarPng, { status: 200, headers: { "content-type": "image/png" } }));
	const { readFile } = await import("node:fs/promises");
	const res = await api("POST", "/api/users", {
		cookie: adminCookie,
		body: { name: "Grav Atar", email: "gravatar-user@example.com" },
	});
	assert.equal(res.status, 201, res.text);
	const createdId = res.body.id;
	assert.ok(createdId > 0);
	assert.equal(res.body.avatar, `/images/gravatar/${createdId}.png`);
	const stored = await readFile(`/data/npmplus/gravatar/${createdId}.png`);
	assert.equal(stored.subarray(0, 4).toString("hex"), "89504e47");
});

it("a failed gravatar download falls back to the default avatar", async (t) => {
	mockGravatarFetch(t, () => new Response("nope", { status: 500 }));
	const res = await api("POST", "/api/users", {
		cookie: adminCookie,
		body: {
			name: "Grav Fail",
			email: "gravatar-fail@example.com",
			auth: { type: "password", secret: "Grav-Fail-1" },
		},
	});
	assert.equal(res.status, 201, res.text);
	assert.equal(res.body.avatar, "/images/default-avatar.svg");
});

it("a custom local avatar survives a user update", async (_t) => {
	const user = await insertUser({
		email: "local-avatar@example.com",
		password: "Local-Avatar-1",
		npmplus_is_admin: 0,
	});
	await userModel.query().patchAndFetchById(user.id, { avatar: "/images/avatar/local.jpg" });
	const res = await api("PUT", `/api/users/${user.id}`, {
		cookie: adminCookie,
		body: { name: "Renamed", email: "local-avatar@example.com" },
	});
	assert.equal(res.status, 200, res.text);
	assert.equal(res.body.avatar, "/images/avatar/local.jpg");
});

it("login backfills the avatar of a user whose row has none", async (t) => {
	// this mimics the installer seed path, which inserts the user directly
	// with an empty avatar and never runs the gravatar download
	const seeded = await insertUser({ email: "backfill@example.com", password: "Backfill-1", npmplus_is_admin: 1 });
	assert.equal(seeded.avatar, "");

	mockGravatarFetch(t, () => new Response(gravatarPng, { status: 200, headers: { "content-type": "image/png" } }));
	const login = await api("POST", "/api/tokens", {
		body: { identity: "backfill@example.com", secret: "Backfill-1" },
	});
	assert.equal(login.status, 200, login.text);

	// the backfill runs in the background so it cannot slow the login down
	for (let waited = 0; waited < 5000; waited += 100) {
		const row = await userModel.query().findById(seeded.id);
		if (row.avatar === `/images/gravatar/${seeded.id}.png`) return;
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	assert.fail("login did not backfill the missing gravatar avatar");
});

it("a failed backfill leaves the avatar empty for the next login to retry", async (t) => {
	const seeded = await insertUser({
		email: "backfill-fail@example.com",
		password: "Backfill-2",
		npmplus_is_admin: 1,
	});
	mockGravatarFetch(t, () => new Response("nope", { status: 500 }));
	const login = await api("POST", "/api/tokens", {
		body: { identity: "backfill-fail@example.com", secret: "Backfill-2" },
	});
	assert.equal(login.status, 200, login.text);
	await new Promise((resolve) => setTimeout(resolve, 300));
	const row = await userModel.query().findById(seeded.id);
	assert.equal(row.avatar, "");
});

it("security telemetry requires admin access and represents an empty collector honestly", async () => {
	assert.equal((await api("GET", "/api/crowdsec/telemetry")).status, 403);
	assert.equal((await api("GET", "/api/crowdsec/telemetry", { cookie: peonCookie })).status, 403);
	const result = await api("GET", "/api/crowdsec/telemetry?window_hours=1", { cookie: adminCookie });
	assert.equal(result.status, 200);
	assert.equal(result.body.window_hours, 1);
	assert.equal(result.body.nginx.status, "unavailable");
	assert.equal(result.body.nginx.incomplete, true);
	assert.deepEqual(result.body.nginx.hosts, []);
});

it("extended alert history retains the admin gate", async () => {
	for (const path of ["/attackers", "/attackers/timeline?ip=192.0.2.1", "/attackers/events/1"]) {
		assert.equal((await api("GET", `/api/crowdsec${path}`)).status, 403);
		assert.equal((await api("GET", `/api/crowdsec${path}`, { cookie: peonCookie })).status, 403);
	}
	assert.equal((await api("GET", "/api/crowdsec/history/alerts?cursor=")).status, 403);
	assert.equal((await api("GET", "/api/crowdsec/history/alerts?cursor=", { cookie: peonCookie })).status, 403);
});

// ---------------------------------------------------------------------------
// Upstream merge (4952ce4b): session-revocation semantics. A password change,
// MFA change, or session revoke stamps user.npmplus_token_valid_after; tokens
// issued before the stamp die with 401 (AuthError "Token has been revoked"),
// and the self-service flows must issue a fresh cookie so the acting session
// survives its own revocation.
//
// NOTE on the users-route rate limiter: routes/users.js counts FAILED
// requests (5 per 5 min, skipSuccessfulRequests). Deliberate failures here
// are budgeted: one 400 (missing current password) and one 403 (peon revoking
// another user). Session-death (401) assertions therefore run against
// /api/nginx/proxy-hosts, which has no limiter, instead of /api/users/me.
// ---------------------------------------------------------------------------

it("a self password change issues a fresh cookie and kills the old session", async () => {
	const NEW_PASSWORD = "Rotated-Pass-2";
	const login1 = await api("POST", "/api/tokens", { body: { identity: PEON_EMAIL, secret: PEON_PASSWORD } });
	assert.equal(login1.status, 200, login1.text);
	const oldCookie = sessionCookieOf(login1);
	assert.ok(oldCookie, "initial login set no cookie");

	const change = await api("PUT", `/api/users/${peonId}/auth`, {
		cookie: oldCookie,
		body: { type: "password", current: PEON_PASSWORD, secret: NEW_PASSWORD },
	});
	assert.equal(change.status, 200, change.text);
	// the self-change must hand out a token stamped after the revocation
	const freshCookie = sessionCookieOf(change);
	assert.ok(freshCookie, "self password change did not issue a fresh session cookie");
	assert.notEqual(freshCookie, oldCookie, "fresh cookie equals the revoked one");

	// the OLD token now fails as an authentication failure (401), keeping the
	// frontend's "log in again" semantics (limiter-free route)
	assert.equal(
		(await api("GET", "/api/nginx/proxy-hosts", { cookie: oldCookie })).status,
		401,
		"the pre-change session was not revoked",
	);
	// the fresh cookie keeps working
	assert.equal((await api("GET", "/api/nginx/proxy-hosts", { cookie: freshCookie })).status, 200);

	// the old password is dead and the new one works
	assert.equal(
		(await api("POST", "/api/tokens", { body: { identity: PEON_EMAIL, secret: PEON_PASSWORD } })).status,
		403,
		"the old password still authenticates",
	);
	const login2 = await api("POST", "/api/tokens", { body: { identity: PEON_EMAIL, secret: NEW_PASSWORD } });
	assert.equal(login2.status, 200, login2.text);
	peonCookie = sessionCookieOf(login2);
	assert.ok(peonCookie, "re-login after password change set no cookie");
	assert.equal(
		(await api("GET", "/api/nginx/proxy-hosts", { cookie: peonCookie })).status,
		200,
		"immediate re-login must issue a usable session",
	);
	const refreshed = await api("GET", "/api/tokens", { cookie: peonCookie });
	assert.equal(refreshed.status, 200, refreshed.text);
	const refreshedCookie = sessionCookieOf(refreshed);
	assert.ok(refreshedCookie);
	assert.equal((await api("GET", "/api/nginx/proxy-hosts", { cookie: refreshedCookie })).status, 200);
});

it("a self password change without the current password is refused", async () => {
	const res = await api("PUT", `/api/users/${peonId}/auth`, {
		cookie: peonCookie,
		body: { type: "password", secret: "Still-No-Current-1" },
	});
	assert.equal(res.status, 400, res.text);
	// the refusal must not have stamped token_valid_after: the session lives
	assert.equal((await api("GET", "/api/nginx/proxy-hosts", { cookie: peonCookie })).status, 200);
});

it("an admin password change for another user does not refresh the admin session", async () => {
	const OTHER_PASSWORD = "Other-User-Pass-3";
	const created = await api("POST", "/api/users", {
		cookie: adminCookie,
		body: {
			name: "Rotated",
			email: "rotated@example.com",
			auth: { type: "password", secret: OTHER_PASSWORD },
		},
	});
	assert.equal(created.status, 201, created.text);
	const otherId = created.body.id;

	// admin rotates the OTHER user's password: no fresh cookie for the admin
	const change = await api("PUT", `/api/users/${otherId}/auth`, {
		cookie: adminCookie,
		body: { type: "password", secret: "Rotated-Pass-4" },
	});
	assert.equal(change.status, 200, change.text);
	assert.ok(!sessionCookieOf(change), "admin session was refreshed while changing someone else's password");
	// admin session is untouched by the other user's stamp
	assert.equal((await api("GET", "/api/users/me", { cookie: adminCookie })).status, 200);
	// the other user's pre-change password is dead
	assert.equal(
		(await api("POST", "/api/tokens", { body: { identity: "rotated@example.com", secret: OTHER_PASSWORD } }))
			.status,
		403,
		"the other user's pre-change password still works",
	);
});

it("revoking your own sessions clears the cookie and sets the oidc opt-out", async () => {
	// dedicated session so the shared peon cookie survives this test
	const login = await api("POST", "/api/tokens", { body: { identity: PEON_EMAIL, secret: "Rotated-Pass-2" } });
	assert.equal(login.status, 200, login.text);
	const cookie = sessionCookieOf(login);
	assert.ok(cookie);

	const revoke = await api("DELETE", "/api/users/me/sessions", { cookie });
	assert.equal(revoke.status, 200, revoke.text);

	// the response must clear the session cookie and set the OIDC no-redirect
	// opt-out the login page reads after a self-revoke
	const cleared = revoke.setCookie.find((c) => CLEARED_SESSION_COOKIE_RE.test(c));
	assert.ok(cleared, "self session revoke did not clear the session cookie");
	const noRedirect = revoke.setCookie.find((c) => c.startsWith(OIDC_NO_REDIRECT_PREFIX));
	assert.ok(noRedirect, "self session revoke did not set the OIDC no-redirect cookie");
	assert.ok(OIDC_NO_REDIRECT_EXPIRY_RE.test(noRedirect), "oidc no-redirect cookie has no expiry");

	// the revoked session dies as 401 (limiter-free route) and re-login works
	assert.equal((await api("GET", "/api/nginx/proxy-hosts", { cookie })).status, 401);
	await nextSecond();
	const relogin = await api("POST", "/api/tokens", { body: { identity: PEON_EMAIL, secret: "Rotated-Pass-2" } });
	assert.equal(relogin.status, 200, relogin.text);
	assert.ok(sessionCookieOf(relogin), "re-login after self session revoke set no cookie");
	// the self-revoke stamped the whole USER, so the shared peon cookie also
	// died; refresh it for the tests that follow
	peonCookie = sessionCookieOf(relogin);
});

it("revoking another user's sessions requires admin and does not clear the caller cookie", async () => {
	// a non-admin revoking someone else gets the permission wall (403)
	const otherSessions = await api("DELETE", `/api/users/${adminId}/sessions`, { cookie: peonCookie });
	assert.equal(otherSessions.status, 403);

	// admin revoking the peon's sessions: the peon dies, the admin survives
	const revoke = await api("DELETE", `/api/users/${peonId}/sessions`, { cookie: adminCookie });
	assert.equal(revoke.status, 200, revoke.text);
	assert.ok(!sessionCookieOf(revoke), "admin session was cleared while revoking the peon");
	const cleared = revoke.setCookie.find((c) => c.startsWith("__Host-npmplus_oidc_no_redirect"));
	assert.ok(!cleared, "oidc opt-out was set for a revoke of another user");
	assert.equal((await api("GET", "/api/users/me", { cookie: adminCookie })).status, 200);

	// the peon's session (issued at the end of the previous test) dies as 401
	// (limiter-free route) and can simply log back in
	assert.equal((await api("GET", "/api/nginx/proxy-hosts", { cookie: peonCookie })).status, 401);
	await nextSecond();
	const back = await api("POST", "/api/tokens", { body: { identity: PEON_EMAIL, secret: "Rotated-Pass-2" } });
	assert.equal(back.status, 200, back.text);
	peonCookie = sessionCookieOf(back);
	assert.ok(peonCookie);
});

it("a revoked session is rejected on every request, not only the first after revoke", async () => {
	// pin that the revocation check runs per-request against the database
	// stamp: issue two requests on the same cookie, revoke between them
	await nextSecond();
	const cookie = sessionCookieOf(
		await api("POST", "/api/tokens", { body: { identity: PEON_EMAIL, secret: "Rotated-Pass-2" } }),
	);
	assert.ok(cookie);
	assert.equal((await api("GET", "/api/nginx/proxy-hosts", { cookie })).status, 200);
	await api("DELETE", "/api/users/me/sessions", { cookie });
	// same cookie object, brand-new request: must hit the revocation check
	assert.equal((await api("GET", "/api/nginx/proxy-hosts", { cookie })).status, 401);
});

it("delegated proxy CRUD cannot publish local sockets or named upstreams", {
	skip: process.platform === "win32" ? "local socket / named upstream publication is POSIX-only" : false,
}, async (t) => {
	t.mock.method(utils, "execFile", async () => ({ stdout: "ok" }));
	await insertUser({
		email: "socket-manager@example.com",
		password: "Socket-Manager-1",
		npmplus_is_admin: 0,
		permissions: { proxy_hosts: "manage" },
	});
	const login = await api("POST", "/api/tokens", {
		body: { identity: "socket-manager@example.com", secret: "Socket-Manager-1" },
	});
	assert.equal(login.status, 200, login.text);
	const cookie = sessionCookieOf(login);
	const body = {
		domain_names: ["socket-audit.example.com"],
		forward_scheme: "http",
		forward_host: "127.0.0.1",
		forward_port: 8080,
	};
	for (const host of ["unix:/run/nginx-control.sock", "unix:/tmp/application.sock", "cu_internal"]) {
		const rejected = await api("POST", "/api/nginx/proxy-hosts", {
			cookie,
			body: { ...body, forward_host: host, forward_port: null },
		});
		assert.equal(rejected.status, 403, rejected.text);
	}
	const created = await api("POST", "/api/nginx/proxy-hosts", { cookie, body });
	assert.equal(created.status, 201, created.text);
	const url = `/api/nginx/proxy-hosts/${created.body.id}`;
	const updated = await api("PUT", url, {
		cookie,
		body: { forward_host: "unix:/run/nginx-control.sock", forward_port: null },
	});
	assert.equal(updated.status, 403, updated.text);
	const location = {
		path: "/private",
		forward_scheme: "http",
		forward_host: "unix:/run/npmplus.sock",
		forward_port: null,
		npmplus_access_list_ids: [],
		npmplus_access_list_type: "global",
	};
	const custom = await api("PUT", url, { cookie, body: { locations: [location] } });
	assert.equal(custom.status, 403, custom.text);
	const unchanged = await api("GET", url, { cookie });
	assert.equal(unchanged.body.forward_host, "127.0.0.1");
	assert.equal((await api("DELETE", url, { cookie })).status, 200);
});

it("access-list usernames reject record delimiters and preserve ordinary credentials", async () => {
	const oversizedPassword = await api("POST", "/api/nginx/access-lists", {
		cookie: adminCookie,
		body: { name: "oversized-password", items: [{ username: "valid-user", password: "é".repeat(40) }] },
	});
	assert.equal(oversizedPassword.status, 400, "the bcrypt limit is 72 bytes, not 72 characters");
	for (const username of [
		"user:injected",
		"user\ninjected",
		"user\rinjected",
		"user\u0000",
		"user\t",
		"x".repeat(256),
	]) {
		const result = await api("POST", "/api/nginx/access-lists", {
			cookie: adminCookie,
			body: { name: "invalid-user", items: [{ username, password: "test-password" }] },
		});
		assert.equal(result.status, 400, result.text);
	}
	const created = await api("POST", "/api/nginx/access-lists", {
		cookie: adminCookie,
		body: { name: "valid-user", items: [{ username: "valid.user@example.com", password: "test-password" }] },
	});
	assert.equal(created.status, 201, created.text);
	const oversizedUpdate = await api("PUT", `/api/nginx/access-lists/${created.body.id}`, {
		cookie: adminCookie,
		body: { items: [{ username: "valid.user@example.com", password: "é".repeat(40) }] },
	});
	assert.equal(oversizedUpdate.status, 400, "updates must also reject passwords over 72 bytes");
	const updated = await api("PUT", `/api/nginx/access-lists/${created.body.id}`, {
		cookie: adminCookie,
		body: { items: [{ username: "bad:record", password: "test-password" }] },
	});
	assert.equal(updated.status, 400, updated.text);
	const { default: accessLists } = await import("../internal/access-list.js");
	await accessLists.writeData("/data/access/legacy-audit", [
		{ username: "injected\nrecord", password: "synthetic-hash" },
		{ username: "valid", password: "synthetic-hash" },
	]);
	assert.equal(readFileSync("/data/access/legacy-audit", "utf8"), "valid:synthetic-hash\n");
});

it("MFA changes await the new session before setting the enrollment and backup-code cookies", async (t) => {
	const email = "mfa-session-refresh@example.test";
	const password = "Mfa-Session-Fixture-1";
	const user = await insertUser({ email, password, npmplus_is_admin: 0 });
	const login = await api("POST", "/api/tokens", {
		body: { identity: email, secret: password },
		headers: { "x-forwarded-for": "192.0.2.166" },
	});
	assert.equal(login.status, 200, login.text);
	const oldCookie = sessionCookieOf(login);
	const setup = await api("POST", `/api/users/${user.id}/mfa/totp`, { cookie: oldCookie });
	assert.equal(setup.status, 200, setup.text);
	const enabled = await api("POST", `/api/users/${user.id}/mfa/totp/enable`, {
		cookie: oldCookie,
		body: { code: await generate({ secret: setup.body.secret }) },
	});
	assert.equal(enabled.status, 200, enabled.text);
	const enabledCookie = sessionCookieOf(enabled);
	assert.ok(enabledCookie);
	assert.equal((await api("GET", "/api/users/me", { cookie: enabledCookie })).status, 200);
	assert.equal((await api("GET", "/api/users/me", { cookie: oldCookie })).status, 401);
	// Enrollment consumed its code; advance the clock without bypassing real verification.
	const realNow = Date.now;
	t.mock.method(Date, "now", () => realNow() + 31000);
	const regenerated = await api("POST", `/api/users/${user.id}/mfa/backup-codes`, {
		cookie: enabledCookie,
		body: { code: await generate({ secret: setup.body.secret }) },
	});
	assert.equal(regenerated.status, 200, regenerated.text);
	assert.equal(regenerated.body.backup_codes.length, 8);
	assert.equal((await api("GET", "/api/users/me", { cookie: sessionCookieOf(regenerated) })).status, 200);
	assert.equal((await api("GET", "/api/users/me", { cookie: enabledCookie })).status, 401);
});
