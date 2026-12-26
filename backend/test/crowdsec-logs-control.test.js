// Contract tests for the log-tail control client: fixed verbs only, strict
// reply validation, and client-side re-masking as a second line of defense.
import "./helpers/environment.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import it from "node:test";
import { createLogControl } from "../internal/crowdsec-logs.js";

const fixture = async (t, reply) => {
	const directory = await mkdtemp(path.join(os.tmpdir(), "npmplus-logs-"));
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
	return { client: createLogControl(socketPath), verbs };
};

const unixOnly = {
	skip: process.platform === "win32" ? "Unix domain socket control interface is unsupported on Windows" : false,
};

const okReply = (extra = {}) =>
	`${JSON.stringify({ version: 1, available: true, source: "agent", lines: ['level=info msg="ok" module=agent'], truncated: false, ...extra })}\n`;

it("log control maps every source to one fixed verb and sanitizes the reply", unixOnly, async (t) => {
	const { client, verbs } = await fixture(t, okReply({ key: "fixture-secret", path: "/root" }));
	const result = await client.fetch("agent");
	assert.deepEqual(result, {
		available: true,
		source: "agent",
		lines: ['level=info msg="ok" module=agent'],
		truncated: false,
		count: 1,
	});
	assert.deepEqual(verbs, ["LOG:AGN\n"]);
});

it("log control dials nothing and rejects unknown sources", unixOnly, async (t) => {
	const { client, verbs } = await fixture(t, okReply());
	await assert.rejects(client.fetch("shutdown"), { message: "crowdsec.logs.invalid" });
	await assert.rejects(client.fetch("../etc/passwd"), { message: "crowdsec.logs.invalid" });
	await assert.rejects(client.fetch(undefined), { message: "crowdsec.logs.invalid" });
	assert.deepEqual(verbs, []);
});

it("log control re-masks lines that arrive unredacted", unixOnly, async (t) => {
	const lines = [
		'level=warning msg="login failure password=hunter2 from 10.0.0.5" module=lapi',
		"Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF123",
		// biome-ignore lint/security/noSecrets: fixture values are fake credentials the masking tests must catch
		"cookie: ***=AbCdEf123456; theme=dark",
		// biome-ignore lint/security/noSecrets: fixture values are fake credentials the masking tests must catch
		'level=info msg="body {\\"api_key\\": \\"AKIAEXAMPLE123\\"}" module=lapi',
		"GET /v1/decisions/stream HTTP/1.1 200 1.2ms",
	];
	const { client } = await fixture(
		t,
		`${JSON.stringify({ version: 1, available: true, source: "agent", lines, truncated: false })}\n`,
	);
	const result = await client.fetch("agent");
	const joined = JSON.stringify(result);
	// biome-ignore lint/security/noSecrets: fixture values are fake credentials the masking tests must catch
	for (const secret of ["hunter2", "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9", "AbCdEf123456", "AKIAEXAMPLE123"])
		assert.ok(!joined.includes(secret), `secret leaked: ${secret}`);
	assert.ok(joined.includes("[REDACTED]"));
	assert.ok(
		result.lines.some((line) => line.includes("GET /v1/decisions/stream HTTP/1.1 200")),
		"innocent line must survive intact",
	);
});

it("log control rejects malformed or oversized replies as unavailable", unixOnly, async (t) => {
	const bad = [
		// version mismatch (old daemon)
		`${JSON.stringify({ version: 2, available: true, source: "agent", lines: [], truncated: false })}\n`,
		// lines not an array
		`${JSON.stringify({ version: 1, available: true, source: "agent", lines: "all of them", truncated: false })}\n`,
		// a non-string element
		`${JSON.stringify({ version: 1, available: true, source: "agent", lines: [42], truncated: false })}\n`,
		// more lines than the contract allows
		`${JSON.stringify({ version: 1, available: true, source: "agent", lines: new Array(501).fill("x"), truncated: true })}\n`,
		// one line over the hard byte budget
		`${JSON.stringify({ version: 1, available: true, source: "agent", lines: ["z".repeat(5000)], truncated: false })}\n`,
		// wrong source for the requested verb
		`${JSON.stringify({ version: 1, available: true, source: "lapi", lines: [], truncated: false })}\n`,
	];
	for (const reply of bad) {
		const { client } = await fixture(t, reply);
		await assert.rejects(client.fetch("agent"), { message: "crowdsec.logs.control-unavailable" });
	}
	// oversized payload never parses
	const { client: huge } = await fixture(
		t,
		`${JSON.stringify({ version: 1, available: true, source: "agent", lines: ["a".repeat(3_000_000)], truncated: false })}\n`,
	);
	await assert.rejects(huge.fetch("agent"), { message: "crowdsec.logs.control-unavailable" });
	// silent daemon times out as unavailable
	const { client: silent } = await fixture(t, null);
	await assert.rejects(silent.fetch("agent"), { message: "crowdsec.logs.control-unavailable" });
	// absent daemon is a stable 503
	const absent = createLogControl(path.join(os.tmpdir(), "npmplus-logs-absent.sock"));
	await assert.rejects(absent.fetch("agent"), { message: "crowdsec.logs.control-unavailable" });
});

it("log control passes daemon-unavailable as an explicit closed shape", unixOnly, async (t) => {
	const { client } = await fixture(
		t,
		`${JSON.stringify({ version: 1, available: false, source: "agent", lines: [], truncated: false })}\n`,
	);
	assert.deepEqual(await client.fetch("agent"), {
		available: false,
		source: "agent",
		lines: [],
		truncated: false,
		count: 0,
	});
});
