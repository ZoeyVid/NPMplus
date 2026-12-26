import net from "node:net";
import { publicError } from "./crowdsec.js";

// One fixed wire verb per supported bot-challenge scoring mode. The mapping is
// closed on purpose: no caller, route or user string can influence the bytes
// that reach the host daemon — an unknown mode never dials the socket at all.
const MODES = { balanced: "BOTMODE:BAL", strict: "BOTMODE:STR", permissive: "BOTMODE:PER" };
const MODE_NAMES = Object.keys(MODES);
const STATES = new Set(["idle", "running", "failed", "rollback-failed"]);
const REASONS = new Set(["busy", "unsupported", "cooldown"]);

// Only fixed verbs cross this boundary. The host never receives a command,
// filename, hub item name, or user-controlled policy from the web app.
export const createBotModeControl = (socketPath = "/run/npmplus-crs-control/control.sock") => {
	const exchange = (verb) =>
		new Promise((resolve, reject) => {
			const socket = net.createConnection(socketPath);
			let body = "";
			const finish = (error, result) => {
				clearTimeout(timer);
				socket.destroy();
				if (error) reject(publicError("crowdsec.bot-mode.control-unavailable", 503));
				else resolve(result);
			};
			const timer = setTimeout(() => finish(true), 3000);
			socket.on("error", () => finish(true));
			socket.on("connect", () => socket.write(`${verb}\n`));
			socket.on("data", (chunk) => {
				body += chunk.toString("utf8");
				if (Buffer.byteLength(body) > 1024) return finish(true);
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
		// An old daemon that does not speak BOTSTAT answers with a shape this
		// validator rejects, so pre-upgrade hosts report the feature as
		// unavailable instead of guessing a mode. Fail closed, never emulate.
		status: async () => {
			const data = await exchange("BOTSTAT").catch(() => null);
			if (
				data?.version !== 1 ||
				data.available !== true ||
				typeof data.eligible !== "boolean" ||
				!STATES.has(data.state) ||
				!(data.mode === null || MODE_NAMES.includes(data.mode)) ||
				!MODE_NAMES.every((mode) => typeof data.installed?.[mode] === "boolean")
			)
				throw publicError("crowdsec.bot-mode.control-unavailable", 503);
			return {
				available: true,
				eligible: data.eligible,
				mode: data.mode,
				installed: Object.fromEntries(MODE_NAMES.map((mode) => [mode, data.installed[mode]])),
				state: data.state,
				retry_after: Number.isSafeInteger(data.retry_after) ? Math.min(300, Math.max(0, data.retry_after)) : 0,
			};
		},
		set: async (mode) => {
			const verb = MODES[mode];
			if (typeof verb !== "string") throw publicError("crowdsec.bot-mode.control-invalid", 400);
			const data = await exchange(verb);
			if (data?.accepted === true && (data.state === "running" || data.state === "idle"))
				return { accepted: true, state: data.state };
			if (data?.accepted === false && REASONS.has(data.reason))
				throw publicError(`crowdsec.bot-mode.control-${data.reason}`, data.reason === "cooldown" ? 429 : 409);
			if (data?.accepted === false && data.reason === "invalid")
				throw publicError("crowdsec.bot-mode.control-invalid", 400);
			throw publicError("crowdsec.bot-mode.control-unavailable", 503);
		},
	};
};

export default createBotModeControl();
