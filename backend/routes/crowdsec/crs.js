import internalAuditLog from "../../internal/audit-log.js";
import crsControl from "../../internal/crs-control.js";
import jwtdecode from "../../lib/express/jwt-decode.js";
import { crsControlLimit, requireAdmin } from "./shared.js";

export function registerCrs(router) {
	router
		.route("/crs")
		.options((_, res) => res.sendStatus(204))
		.all(jwtdecode)
		.get(async (_, res) => {
			if (!(await requireAdmin(res))) return res.status(403).send({ error: { message: "access.denied" } });
			res.set("Cache-Control", "no-store");
			return res.status(200).send(await crsControl.status());
		})
		.post(crsControlLimit, async (req, res) => {
			if (!(await requireAdmin(res))) return res.status(403).send({ error: { message: "access.denied" } });
			if (!req.is("application/json") || req.body?.mode !== "observe" || Object.keys(req.body).length !== 1)
				return res.status(400).send({ error: { message: "crowdsec.crs.control-invalid" } });
			// Persist intent before asking the host to change its configuration.
			await internalAuditLog.add(res.locals.access, {
				action: "enable-requested",
				object_type: "crowdsec-crs",
				meta: { mode: "observe", status: "requested" },
			});
			return res.status(202).send(await crsControl.enable());
		})
		.delete(crsControlLimit, async (_req, res) => {
			if (!(await requireAdmin(res))) return res.status(403).send({ error: { message: "access.denied" } });
			// Persist intent before asking the host to change its configuration.
			await internalAuditLog.add(res.locals.access, {
				action: "disable-requested",
				object_type: "crowdsec-crs",
				meta: { status: "requested" },
			});
			return res.status(202).send(await crsControl.disable());
		});
}
