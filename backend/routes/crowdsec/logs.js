import net from "node:net";
import internalAuditLog from "../../internal/audit-log.js";
import logsControl from "../../internal/crowdsec-logs.js";
import jwtdecode from "../../lib/express/jwt-decode.js";
import { logsLimit, requireAdmin } from "./shared.js";

const SOURCES = new Set(["agent", "lapi", "bouncer"]);

// Local-network only: loopback, RFC1918, CGNAT, link-local and their IPv6
// counterparts. Anything routable is refused before the host is dialed.
export const isPrivateAddress = (ip) => {
	if (typeof ip !== "string") return false;
	const mapped = ip.startsWith("::ffff:") ? ip.slice(7) : ip;
	if (net.isIPv4(mapped)) {
		const [a, b] = mapped.split(".").map(Number);
		return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127) || a === 0;
	}
	const lower = mapped.toLowerCase();
	return lower === "::1" || lower.startsWith("fe8") || lower.startsWith("fb") || /^[f]c/.test(lower) || lower.startsWith("fd");
};

export function registerLogs(router) {
	router
		.route("/logs")
		.options((_, res) => res.sendStatus(204))
		.all(jwtdecode)
		.get(logsLimit, async (req, res) => {
			if (!(await requireAdmin(res))) return res.status(403).send({ error: { message: "access.denied" } });
			if (!isPrivateAddress(req.ip)) return res.status(403).send({ error: { message: "access.denied" } });
			// closed parameter: the value selects one fixed host-side verb only
			if (!SOURCES.has(req.query?.source)) return res.status(400).send({ error: { message: "crowdsec.logs.invalid" } });
			// Reads are audited before dialing the host so the trail survives a daemon fault.
			await internalAuditLog.add(res.locals.access, {
				action: "read",
				object_type: "crowdsec-logs",
				meta: { source: req.query.source, status: "requested" },
			});
			res.set("Cache-Control", "no-store");
			return res.status(200).send(await logsControl.fetch(req.query.source));
		});
}
