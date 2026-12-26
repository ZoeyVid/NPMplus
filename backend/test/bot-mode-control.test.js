import "./helpers/environment.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import it from "node:test";
import { createBotModeControl } from "../internal/bot-mode.js";

const fixture = async (t, reply) => {
	const directory = await mkdtemp(path.join(os.tmpdir(), "npmplus-bot-mode-"));
	const socketPath = path.join(directory, "control.sock");
	const verbs = [];
	const connections = [];
	const server = net.createServer((socket) => {
		connections.push(socket);
		socket.on("error", () => {});
		socket.once("data", (data) => {
			verbs.push(data.toString());
			if (reply === null) return;
			socket.end(reply);
		});
	});
	await new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(socketPath, resolve);
	});
	t.after(async () => {
		for (const connection of connections) connection.destroy();
		await new Promise((resolve) => server.close(resolve));
		await rm(directory, { recursive: true, force: true });
	});
	return { client: createBotModeControl(socketPath), verbs };
};

it("bot mode control sanitizes host status and drops unknown fields", {
	skip: process.platform === "win32" ? "Unix domain socket control interface is unsupported on Windows" : false,
}, async (t) => {
	const { client, verbs } = await fixture(
		t,
		`${JSON.stringify({
			version: 1,
			available: true,
			eligible: true,
			mode: "strict",
			installed: { balanced: true, strict: true, permissive: false },
			state: "idle",
			retry_after: 12,
			key: "fixture-secret",
			path: "/root",
		})}\n`,
	);
	assert.deepEqual(await client.status(), {
		available: true,
		eligible: true,
		mode: "strict",
		installed: { balanced: true, strict: true, permissive: false },
		state: "idle",
		retry_after: 12,
	});
	assert.deepEqual(verbs, ["BOTSTAT\n"]);
});

it("bot mode control rejects contradictory or unknown status shapes", {
	skip: process.platform === "win32" ? "Unix domain socket control interface is unsupported on Windows" : false,
}, async (t) => {
	// a mode the daemon does not speak surfaces as unavailable, never echoed back
	const weird = await fixture(
		t,
		`${JSON.stringify({ version: 1, available: true, eligible: true, mode: "yolo", installed: {}, state: "idle", retry_after: 0 })}\n`,
	);
	await assert.rejects(weird.client.status(), { message: "crowdsec.bot-mode.control-unavailable" });
	// missing fields are unavailable, not guessed
	const partial = await fixture(t, `${JSON.stringify({ version: 1 })}\n`);
	await assert.rejects(partial.client.status(), { message: "crowdsec.bot-mode.control-unavailable" });
	// an unreachable daemon is a stable 503
	const client = createBotModeControl(path.join(os.tmpdir(), "npmplus-bot-mode-absent.sock"));
	await assert.rejects(client.status(), { message: "crowdsec.bot-mode.control-unavailable" });
});

it("bot mode control maps every mode name to one fixed verb byte sequence", {
	skip: process.platform === "win32" ? "Unix domain socket control interface is unsupported on Windows" : false,
}, async (t) => {
	for (const [mode, verb] of [
		["balanced", "BOTMODE:BAL\n"],
		["strict", "BOTMODE:STR\n"],
		["permissive", "BOTMODE:PER\n"],
	]) {
		const { client, verbs } = await fixture(t, '{"accepted":true,"state":"running","output":"not-public"}\n');
		assert.deepEqual(await client.set(mode), { accepted: true, state: "running" });
		assert.deepEqual(verbs, [verb]);
	}
});

it("bot mode control refuses invalid modes without even dialing the host (platform independent)", async () => {
	const client = createBotModeControl(path.join(os.tmpdir(), "npmplus-bot-mode-never-dialed.sock"));
	for (const value of ["../../etc/crowdsec", "BALANCED", "balanced ", "", null, undefined, 7, { mode: "strict" }]) {
		await assert.rejects(client.set(value), { message: "crowdsec.bot-mode.control-invalid" });
	}
});

it("bot mode control never forwards non-mode arguments to the host", {
	skip: process.platform === "win32" ? "Unix domain socket control interface is unsupported on Windows" : false,
}, async (t) => {
	const { client, verbs } = await fixture(t, '{"accepted":true,"state":"running"}\n');
	for (const value of ["../../etc/crowdsec", "BALANCED", "balanced ", "", null, undefined, 7, { mode: "strict" }]) {
		await assert.rejects(client.set(value), { message: "crowdsec.bot-mode.control-invalid" });
	}
	assert.deepEqual(verbs, []);
});

it("bot mode control maps refusals to stable public errors", {
	skip: process.platform === "win32" ? "Unix domain socket control interface is unsupported on Windows" : false,
}, async (t) => {
	const busy = await fixture(t, '{"accepted":false,"reason":"busy"}\n');
	await assert.rejects(busy.client.set("strict"), { message: "crowdsec.bot-mode.control-busy", status: 409 });
	const cooldown = await fixture(t, '{"accepted":false,"reason":"cooldown"}\n');
	await assert.rejects(cooldown.client.set("strict"), { message: "crowdsec.bot-mode.control-cooldown", status: 429 });
	const unsupported = await fixture(t, '{"accepted":false,"reason":"unsupported"}\n');
	await assert.rejects(unsupported.client.set("strict"), {
		message: "crowdsec.bot-mode.control-unsupported",
		status: 409,
	});
	const junk = await fixture(t, "not-json\n");
	await assert.rejects(junk.client.set("strict"), { message: "crowdsec.bot-mode.control-unavailable" });
});
