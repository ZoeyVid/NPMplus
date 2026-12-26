// HTTP-level tests for the bot-challenge mode control route. Separate process
// on purpose: the route shares the CRS control rate-limit bucket, and mixing
// these requests into crs tests would shift its fixed boundaries.

import "./helpers/environment.js";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import process from "node:process";
import { after, test as it } from "node:test";
import internalAuditLog from "../internal/audit-log.js";
import botModeControl from "../internal/bot-mode.js";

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
const authModel = (await import("../models/auth.js")).default;
const userModel = (await import("../models/user.js")).default;
const userPermissionModel = (await import("../models/user_permission.js")).default;

await migrateUp();

const ADMIN_EMAIL = "admin@example.com";
const ADMIN_PASSWORD = "Correct-Horse-1";
const PEON_EMAIL = "peon@example.com";
const PEON_PASSWORD = "Peon-Pass-1";

const insertUser = async ({ email, password, npmplus_is_admin }) => {
	const user = await userModel
		.query()
		.insertAndFetch({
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

await insertUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD, npmplus_is_admin: 1 });
await insertUser({ email: PEON_EMAIL, password: PEON_PASSWORD, npmplus_is_admin: 0 });

const server = app.listen(0, "127.0.0.1");
const listening = new Promise((resolve, reject) => {
	server.on("listening", resolve);
	server.on("error", reject);
});

const api = async (method, path, { body, cookie } = {}) => {
	await listening;
	const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
		signal: AbortSignal.timeout(15_000),
		method,
		headers: {
			...(body === undefined ? {} : { "content-type": "application/json" }),
			...(cookie ? { cookie } : {}),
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

const login = async (email, secret) => {
	const res = await api("POST", "/api/tokens", { body: { identity: email, secret } });
	if (res.status !== 200) throw new Error(`login failed: ${res.text}`);
	const raw = res.setCookie.find((c) => c.startsWith("__Host-Http-token="));
	if (!raw) throw new Error("no __Host-Http-token cookie was set");
	return raw.split(";")[0];
};

const adminCookie = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
const peonCookie = await login(PEON_EMAIL, PEON_PASSWORD);

after(async () => {
	await new Promise((resolve) => server.close(resolve));
});

it("bot mode route requires admin on both verbs and never dials the control for others", async () => {
	const originalStatus = botModeControl.status;
	const originalSet = botModeControl.set;
	let dials = 0;
	botModeControl.status = async () => {
		dials += 1;
		return {
			available: true,
			eligible: true,
			mode: "balanced",
			installed: { balanced: true, strict: false, permissive: false },
			state: "idle",
			retry_after: 0,
		};
	};
	botModeControl.set = async () => {
		dials += 1;
		return { accepted: true, state: "running" };
	};
	try {
		for (const cookie of [undefined, peonCookie]) {
			assert.equal((await api("GET", "/api/crowdsec/bot-mode", { cookie })).status, 403);
			assert.equal(
				(await api("POST", "/api/crowdsec/bot-mode", { cookie, body: { mode: "strict" } })).status,
				403,
			);
		}
		assert.equal(dials, 0);
	} finally {
		botModeControl.status = originalStatus;
		botModeControl.set = originalSet;
	}
});

it("bot mode POST accepts one exact mode key, audits intent, and hands a fixed verb to the host", async () => {
	const originalSet = botModeControl.set;
	const originalAudit = internalAuditLog.add;
	const setArgs = [];
	const audits = [];
	botModeControl.set = async (mode) => {
		setArgs.push(mode);
		return { accepted: true, state: "running" };
	};
	internalAuditLog.add = async (access, entry) => {
		audits.push(entry);
		return originalAudit.call(internalAuditLog, access, entry);
	};
	try {
		// three accepted switches first: the admin bucket holds five per window
		for (const mode of ["balanced", "strict", "permissive"]) {
			const res = await api("POST", "/api/crowdsec/bot-mode", { cookie: adminCookie, body: { mode } });
			assert.equal(res.status, 202);
			assert.deepEqual(res.body, { accepted: true, state: "running" });
		}
		// strict body schema: one key, one of three values, nothing else
		for (const body of [{ mode: "STRICT", extra: 1 }, { mode: "../strict" }]) {
			const res = await api("POST", "/api/crowdsec/bot-mode", { cookie: adminCookie, body });
			assert.equal(res.status, 400, JSON.stringify(body));
			assert.equal(res.body?.error?.message, "crowdsec.bot-mode.control-invalid");
		}
		assert.deepEqual(setArgs, ["balanced", "strict", "permissive"]);
		assert.equal(audits.length, 3);
		for (const [index, entry] of audits.entries()) {
			assert.equal(entry.action, "set-requested");
			assert.equal(entry.object_type, "crowdsec-bot-mode");
			assert.equal(entry.meta.mode, ["balanced", "strict", "permissive"][index]);
			assert.equal(entry.meta.status, "requested");
		}
		// sixth admin attempt: the shared control-rate bucket clamps before the handler
		const limited = await api("POST", "/api/crowdsec/bot-mode", { cookie: adminCookie, body: { mode: "strict" } });
		assert.equal(limited.status, 429);
		assert.deepEqual(setArgs, ["balanced", "strict", "permissive"]); // control was not dialed again
	} finally {
		botModeControl.set = originalSet;
		internalAuditLog.add = originalAudit;
	}
});

it("bot mode GET answers admin with no-store and the sanitized control view", async () => {
	const originalStatus = botModeControl.status;
	botModeControl.status = async () => ({
		available: true,
		eligible: false,
		mode: null,
		installed: { balanced: false, strict: false, permissive: false },
		state: "idle",
		retry_after: 0,
	});
	try {
		const res = await api("GET", "/api/crowdsec/bot-mode", { cookie: adminCookie });
		assert.equal(res.status, 200);
		await listening;
		const raw = await fetch(`http://127.0.0.1:${server.address().port}/api/crowdsec/bot-mode`, {
			headers: { cookie: adminCookie },
		});
		assert.equal(raw.headers.get("cache-control"), "no-store");
		assert.deepEqual(await raw.json(), {
			available: true,
			eligible: false,
			mode: null,
			installed: { balanced: false, strict: false, permissive: false },
			state: "idle",
			retry_after: 0,
		});
	} finally {
		botModeControl.status = originalStatus;
	}
});
