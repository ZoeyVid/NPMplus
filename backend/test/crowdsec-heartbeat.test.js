// The npmplus-ui LAPI machine is created by the installer, but the pinned lua
// bouncer (mzhin/lua-cs-bouncer) never registers nor heartbeats — without this
// loop `cscli machines inspect npmplus-ui` shows Last Heartbeat <nil> forever.
// The heartbeat belongs to the process that actually owns the machine
// credentials: this backend.
import "./helpers/environment.js";
import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import it, { mock } from "node:test";
import { sendCrowdsecHeartbeat, startCrowdsecHeartbeat } from "../internal/crowdsec.js";

const writeMachineKey = async () => {
	await mkdir("/data/crowdsec", { recursive: true });
	await writeFile("/data/crowdsec/lapi-ui-machine.key", "fixture-machine-key\n");
};

const stubFetch = (t, handler) => {
	const calls = [];
	t.mock.method(globalThis, "fetch", async (url, options = {}) => {
		calls.push({ url: String(url), method: options.method || "GET", headers: options.headers || {} });
		return handler(String(url), options);
	});
	return calls;
};

const jsonResponse = (body, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// real-event-loop flush: the mocked interval callbacks still await fs and fetch,
// so wait on the predicate with untampered setTimeout instead of spinning microtasks
const waitFor = async (predicate) => {
	for (let i = 0; i < 200; i++) {
		if (predicate()) return true;
		await new Promise((resolve) => setTimeout(resolve, 1));
	}
	return predicate();
};

const lapiHandler =
	(heartbeatStatus = 200) =>
	(url) => {
		if (url.endsWith("/v1/watchers/login"))
			return jsonResponse({ token: "fixture-token", expires_at: "2026-12-26T00:00:00Z" });
		// production LAPI beats back with 200 and no body at all
		if (url.endsWith("/v1/heartbeat"))
			return heartbeatStatus === 200
				? new Response(null, { status: 200 })
				: jsonResponse({ message: "boom" }, heartbeatStatus);
		return jsonResponse({}, 404);
	};

it("heartbeat logs in with the machine credentials and GETs /v1/heartbeat", async (t) => {
	await writeMachineKey();
	t.after(async () => await rm("/data/crowdsec/lapi-ui-machine.key", { force: true }));
	const calls = stubFetch(t, lapiHandler());

	await sendCrowdsecHeartbeat();

	const login = calls.find((call) => call.url.endsWith("/v1/watchers/login"));
	const beat = calls.find((call) => call.url.endsWith("/v1/heartbeat"));
	assert.ok(login, "a machine login must precede the beat");
	assert.equal(login.method, "POST");
	assert.ok(login.headers["User-Agent"].includes("npmplus"), "LAPI validates the user agent against the machine");
	assert.equal(beat.method, "GET");
	assert.equal(beat.headers.Authorization, "Bearer fixture-token");
});

it("heartbeat performs no network call while the machine key file is absent", async (t) => {
	await rm("/data/crowdsec/lapi-ui-machine.key", { force: true });
	const calls = stubFetch(t, lapiHandler());

	await assert.rejects(sendCrowdsecHeartbeat(), { message: "crowdsec.not-wired-machine" });
	assert.deepEqual(calls, []);
});

it("start beats immediately, repeats on the interval and survives a failing beat", async (t) => {
	await writeMachineKey();
	t.after(async () => await rm("/data/crowdsec/lapi-ui-machine.key", { force: true }));
	mock.timers.enable({ apis: ["setInterval"] });
	t.after(() => mock.timers.reset());
	let beats = 0;
	const calls = stubFetch(t, (url) => {
		if (url.endsWith("/v1/watchers/login"))
			return jsonResponse({ token: "fixture-token", expires_at: "2026-12-26T00:00:00Z" });
		if (url.endsWith("/v1/heartbeat")) {
			const n = beats++;
			return jsonResponse(n === 1 ? { message: "boom" } : {}, n === 1 ? 500 : 200);
		}
		return jsonResponse({}, 404);
	});

	const timer1 = startCrowdsecHeartbeat();
	const timer2 = startCrowdsecHeartbeat();
	assert.equal(timer1, timer2, "a second start must not install a second timer");
	const heartbeats = () => calls.filter((call) => call.url.endsWith("/v1/heartbeat")).length;
	await waitFor(() => heartbeats() >= 1);
	assert.equal(heartbeats(), 1);

	mock.timers.tick(60_000);
	await waitFor(() => heartbeats() >= 2);
	// second beat fails (500) but the timer must not die with it
	assert.equal(heartbeats(), 2);

	mock.timers.tick(60_000);
	await waitFor(() => heartbeats() >= 3);
	assert.equal(heartbeats(), 3);
});

it("a failing beat rejects for a direct caller with a stable error code", async (t) => {
	await writeMachineKey();
	t.after(async () => await rm("/data/crowdsec/lapi-ui-machine.key", { force: true }));
	stubFetch(t, lapiHandler(500));
	await assert.rejects(sendCrowdsecHeartbeat(), { message: "crowdsec.lapi-error" });
});
