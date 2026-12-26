// HTTP-level tests for the log-tail route: admin-only, LAN-only, closed source
// parameter, GET-only, and no cached bodies.
import "./helpers/environment.js";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import process from "node:process";
import { after, test as it } from "node:test";

process.env.COOKIE_SECRET ||= "api-test-cookie-secret";

for (const dir of [
	"/data/npmplus",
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

const { default: app } = await import("../app.js");
const { migrateUp } = await import("../migrate.js");
const { getCompiledSchema } = await import("../schema/index.js");
await getCompiledSchema();
const internalNginx = await import("../internal/nginx.js");
internalNginx.default.reload = async () => {};
const logsControl = (await import("../internal/crowdsec-logs.js")).default;
const authModel = (await import("../models/auth.js")).default;
const userModel = (await import("../models/user.js")).default;
const userPermissionModel = (await import("../models/user_permission.js")).default;

await migrateUp();

const insertUser = async ({ email, password, npmplus_is_admin }) => {
	const user = await userModel.query().insertAndFetch({
		email,
		name: "Test",
		nickname: "tester",
		avatar: "",
		npmplus_is_admin: npmplus_is_admin ? 1 : 0,
	});
	await authModel.query().insert({ user_id: user.id, type: "password", secret: password, meta: {} });
	await userPermissionModel.query().insert({
		user_id: user.id,
		visibility: "all",
		proxy_hosts: "manage",
		redirection_hosts: "manage",
		dead_hosts: "manage",
		streams: "manage",
		access_lists: "manage",
		certificates: "manage",
		npmplus_proxy_upstreams: "manage",
		npmplus_stream_upstreams: "manage",
	});
};

await insertUser({ email: "logs-admin@example.com", password: "Admin-Pass-1", npmplus_is_admin: true });
await insertUser({ email: "logs-peon@example.com", password: "Peon-Pass-1", npmplus_is_admin: false });

const server = app.listen(0, "127.0.0.1");
const listening = new Promise((resolve, reject) => {
	server.on("listening", resolve);
	server.on("error", reject);
});

const api = async (method, path, { body, cookie, forwarded } = {}) => {
	await listening;
	const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
		signal: AbortSignal.timeout(15_000),
		method,
		headers: {
			...(body === undefined ? {} : { "content-type": "application/json" }),
			...(cookie ? { cookie } : {}),
			...(forwarded ? { "x-forwarded-for": forwarded } : {}),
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
	return { status: res.status, body: json, text, headers: res.headers };
};

const login = async (email, secret) => {
	const res = await api("POST", "/api/tokens", { body: { identity: email, secret } });
	if (res.status !== 200) throw new Error(`login failed: ${res.text}`);
	const raw = res.headers.getSetCookie().find((c) => c.startsWith("__Host-Http-token="));
	if (!raw) throw new Error("no __Host-Http-token cookie was set");
	return raw.split(";")[0];
};

const adminCookie = await login("logs-admin@example.com", "Admin-Pass-1");
const peonCookie = await login("logs-peon@example.com", "Peon-Pass-1");

const realFetch = logsControl.fetch;
const shape = {
	available: true,
	source: "agent",
	lines: ['level=info msg="hello" module=agent'],
	truncated: false,
	count: 1,
};
let dials = [];

after(() => {
	logsControl.fetch = realFetch;
	server.close();
	process.exit(0);
});

it("log route is admin-only and LAN-only", async () => {
	dials = [];
	logsControl.fetch = async (source) => {
		dials.push(source);
		return { ...shape, source };
	};
	const anonymous = await api("GET", "/api/crowdsec/logs?source=agent");
	assert.equal(anonymous.status, 403);
	assert.equal(anonymous.body?.error?.message, "access.denied");
	const peon = await api("GET", "/api/crowdsec/logs?source=agent", { cookie: peonCookie });
	assert.equal(peon.status, 403);
	assert.equal(peon.body?.error?.message, "access.denied");
	const wan = await api("GET", "/api/crowdsec/logs?source=agent", { cookie: adminCookie, forwarded: "8.8.8.8" });
	assert.equal(wan.status, 403);
	assert.equal(wan.body?.error?.message, "access.denied");
	assert.deepEqual(dials, [], "no host dial for rejected callers");
});

it("log route serves masked lines only for a closed set of sources", async () => {
	logsControl.fetch = async (source) => ({ ...shape, source });
	const ok = await api("GET", "/api/crowdsec/logs?source=agent", { cookie: adminCookie });
	assert.equal(ok.status, 200);
	assert.deepEqual(ok.body, shape);
	assert.equal(ok.headers.get("cache-control"), "no-store");
	const lan = await api("GET", "/api/crowdsec/logs?source=lapi", { cookie: adminCookie, forwarded: "192.168.1.50" });
	assert.equal(lan.status, 200);
	assert.equal(lan.body.source, "lapi");
	const missing = await api("GET", "/api/crowdsec/logs", { cookie: adminCookie });
	assert.equal(missing.status, 400);
	assert.equal(missing.body?.error?.message, "crowdsec.logs.invalid");
	for (const source of ["shutdown", "../../etc/passwd", "AGENT", "agent%00"]) {
		const bad = await api("GET", `/api/crowdsec/logs?source=${encodeURIComponent(source)}`, {
			cookie: adminCookie,
		});
		assert.equal(bad.status, 400, source);
		assert.equal(bad.body?.error?.message, "crowdsec.logs.invalid", source);
	}
});

it("log route passes through control-unavailable as 503", async () => {
	logsControl.fetch = async () => {
		const { publicError } = await import("../internal/crowdsec.js");
		throw publicError("crowdsec.logs.control-unavailable", 503);
	};
	const down = await api("GET", "/api/crowdsec/logs?source=bouncer", { cookie: adminCookie });
	assert.equal(down.status, 503);
	assert.equal(down.body?.error?.message, "crowdsec.logs.control-unavailable");
});

it("log route is read-only and prefetch-friendly", async () => {
	// no writer verb exists: the method must not be served (express surfaces
	// this as 404/405 depending on the router's method table)
	const post = await api("POST", "/api/crowdsec/logs", { cookie: adminCookie, body: { source: "agent" } });
	assert.ok([404, 405].includes(post.status), `POST must not be served, got ${post.status}`);
	// native app behavior (verified identical on the merged bot-mode route):
	// Express 5 does not dispatch OPTIONS through this mount, anonymous or
	// not, so OPTIONS can never reach the handler and never serves lines
	const options = await api("OPTIONS", "/api/crowdsec/logs", { cookie: adminCookie });
	assert.ok([404, 405].includes(options.status), `OPTIONS must not be served, got ${options.status}`);
});
