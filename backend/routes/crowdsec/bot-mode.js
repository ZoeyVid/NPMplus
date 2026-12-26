import internalAuditLog from "../../internal/audit-log.js";
import botModeControl from "../../internal/bot-mode.js";
import jwtdecode from "../../lib/express/jwt-decode.js";
import { crsControlLimit, requireAdmin } from "./shared.js";

const MODES = new Set(["balanced", "strict", "permissive"]);

export function registerBotMode(router) {
	router
		.route("/bot-mode")
		.options((_, res) => res.sendStatus(204))
		.all(jwtdecode)
		.get(async (_, res) => {
			if (!(await requireAdmin(res))) return res.status(403).send({ error: { message: "access.denied" } });
			res.set("Cache-Control", "no-store");
			return res.status(200).send(await botModeControl.status());
		})
		.post(crsControlLimit, async (req, res) => {
			if (!(await requireAdmin(res))) return res.status(403).send({ error: { message: "access.denied" } });
			// exact one-key schema; the mode maps to one fixed host-side verb
			if (!req.is("application/json") || !MODES.has(req.body?.mode) || Object.keys(req.body).length !== 1)
				return res.status(400).send({ error: { message: "crowdsec.bot-mode.control-invalid" } });
			// Persist intent before asking the host to change its configuration.
			await internalAuditLog.add(res.locals.access, {
				action: "set-requested",
				object_type: "crowdsec-bot-mode",
				meta: { mode: req.body.mode, status: "requested" },
			});
			return res.status(202).send(await botModeControl.set(req.body.mode));
		});
}
