import net from "node:net";
import { publicError } from "./crowdsec.js";

// One fixed wire verb per log source. Like the bot-mode verbs, the mapping is
// closed: no caller, route or query string can influence the bytes that reach
// the host daemon — an unknown source never dials the socket at all.
const SOURCES = { agent: "LOG:AGN", lapi: "LOG:LAP", bouncer: "LOG:BON" };
const MAX_BODY = 2_000_000;
const MAX_LINES = 500;
const MAX_LINE_BYTES = 4096;

// Second line of defense. The host already masks every line before it leaves
// the daemon; the web app re-masks anyway so a regression on either side can
// only ever degrade privacy, never silently restore it.
const REDACTIONS = [
	[/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{2,}/gu, "[REDACTED]"],
	[/\b(?<scheme>bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/giu, "$<scheme> [REDACTED]"],
	[
		/(?<![\w-])(?<key>\b(?:password|passwd|pwd|secret|refresh[_-]?token|reset[_-]?token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|session[_-]?id|authorization|cookie|token|auth)\b[\\\s"']*[=:][\\\s"']*)(?!\[REDACTED\]|bearer\s|basic\s)(?:"[^"\n]*"|'[^'\n]*'|[^,;"'\s}\]]+)/giu,
		// biome-ignore lint/security/noSecrets: redaction patterns MATCH secrets, they contain none
		"$<key>[REDACTED]",
	],
	// biome-ignore lint/security/noSecrets: redaction patterns MATCH secrets, they contain none
	[/(?<prefix>[\w.+-]+:\/\/[^\s/@:]+:)[^\s@]+(?<suffix>@)/gu, "$<prefix>[REDACTED]$<suffix>"],
	[/(?<![\w.-])(?:\d[ -]?){13,16}\d(?![\w.-])/gu, "[REDACTED]"],
];

const redact = (line) => REDACTIONS.reduce((text, [pattern, replacement]) => text.replace(pattern, replacement), line);

// Reads are bound-checked on every field: a hostile or buggy daemon cannot
// make the web app return more than MAX_LINES strings of MAX_LINE_BYTES.
export const createLogControl = (socketPath = "/run/npmplus-crs-control/control.sock") => {
	const exchange = (verb) =>
		new Promise((resolve, reject) => {
			const socket = net.createConnection(socketPath);
			let body = "";
			const finish = (error, result) => {
				clearTimeout(timer);
				socket.destroy();
				if (error) reject(publicError("crowdsec.logs.control-unavailable", 503));
				else resolve(result);
			};
			const timer = setTimeout(() => finish(true), 5000);
			socket.on("error", () => finish(true));
			socket.on("connect", () => socket.write(`${verb}\n`));
			socket.on("data", (chunk) => {
				body += chunk.toString("utf8");
				if (Buffer.byteLength(body) > MAX_BODY) return finish(true);
				if (body.endsWith("\n")) {
					try {
						finish(false, JSON.parse(body));
					} catch {
						finish(true);
					}
				}
			});
			socket.on("end", () => {
				if (!body.endsWith("\n")) finish(true);
			});
		});
	return {
		fetch: async (source) => {
			const verb = SOURCES[source];
			if (typeof verb !== "string") throw publicError("crowdsec.logs.invalid", 400);
			const data = await exchange(verb);
			if (
				data?.version !== 1 ||
				typeof data?.available !== "boolean" ||
				data.source !== source ||
				!Array.isArray(data.lines) ||
				data.lines.length > MAX_LINES ||
				!data.lines.every((line) => typeof line === "string" && Buffer.byteLength(line) <= MAX_LINE_BYTES) ||
				typeof data.truncated !== "boolean"
			)
				throw publicError("crowdsec.logs.control-unavailable", 503);
			if (!data.available) return { available: false, source, lines: [], truncated: false, count: 0 };
			const lines = data.lines.map(redact);
			return { available: true, source, lines, truncated: data.truncated, count: lines.length };
		},
	};
};

export default createLogControl();
