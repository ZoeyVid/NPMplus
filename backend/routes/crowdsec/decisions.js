import internalAuditLog from "../../internal/audit-log.js";
import { lapiFetch, lapiMachineFetch } from "../../internal/crowdsec.js";
import {
	MANUAL_BAN_SCENARIO,
	manualBanTypeAvailable,
	normalizeCrowdsecDecisions,
	parseCrowdsecDecisionId,
	validateManualBan,
} from "../../lib/crowdsec-contract.js";
import jwtdecode from "../../lib/express/jwt-decode.js";
import { express as logger } from "../../logger.js";
import {
	CAPTCHA_ENABLED,
	COMMUNITY_DECISION_ORIGINS,
	LAPI_DECISION_LIMIT,
	LAPI_PAGE_MAX_ITEMS,
	LOCAL_DECISION_ORIGINS,
	queryInteger,
	queryString,
	readContract,
	requireAdmin,
	withManualBanReasons,
} from "./shared.js";

export function registerDecisions(router) {
	router
		.route("/decisions")
		.options((_, res) => res.sendStatus(204))
		.all(jwtdecode)
		.get(async (req, res) => {
			if (!(await requireAdmin(res))) {
				res.status(403).send({ error: { message: "access.denied" } });
				return;
			}

			const paginated = typeof req.query.page === "string" || typeof req.query.page_size === "string";
			const page = queryInteger(req.query.page, 1, 1, 1000);
			const pageSize = queryInteger(req.query.page_size, 25, 1, 100);
			const search = queryString(req.query.search).toLocaleLowerCase();
			const requestedOrigin = queryString(req.query.origin, 32).toLocaleLowerCase();
			const origin = ["all", "local", "community"].includes(requestedOrigin) ? requestedOrigin : "local";
			const requestedEnd = page * pageSize;
			if (paginated && requestedEnd > LAPI_PAGE_MAX_ITEMS) {
				res.status(400).send({ error: { message: "crowdsec.page-too-deep" } });
				return;
			}
			const fetchLimit = (paginated ? LAPI_PAGE_MAX_ITEMS : LAPI_DECISION_LIMIT) + 1;
			const decisionQuery = new URLSearchParams({ limit: String(fetchLimit) });
			if (origin === "local") decisionQuery.set("origins", LOCAL_DECISION_ORIGINS.join(","));
			if (origin === "community") decisionQuery.set("origins", COMMUNITY_DECISION_ORIGINS.join(","));
			const payload = await lapiFetch(`/v1/decisions?${decisionQuery}`);
			const decisions = readContract(normalizeCrowdsecDecisions, payload, "decisions");
			// manual bans carry the operator's reason on the alert message, not on
			// the decision; join it back so the table shows what was typed
			const decisionItems = await withManualBanReasons(decisions);
			if (!paginated) {
				res.status(200).send({
					items: decisionItems.slice(0, LAPI_DECISION_LIMIT),
					limit: LAPI_DECISION_LIMIT,
					truncated: decisionItems.length > LAPI_DECISION_LIMIT,
					page: 1,
					page_size: LAPI_DECISION_LIMIT,
					has_next: decisionItems.length > LAPI_DECISION_LIMIT,
					matched: Math.min(decisionItems.length, LAPI_DECISION_LIMIT),
				});
				return;
			}

			const filtered = decisionItems.slice(0, LAPI_PAGE_MAX_ITEMS).filter((decision) => {
				if (origin === "local" && !LOCAL_DECISION_ORIGINS.includes(decision.origin.toLocaleLowerCase()))
					return false;
				if (origin === "community" && !COMMUNITY_DECISION_ORIGINS.includes(decision.origin.toLocaleLowerCase()))
					return false;
				if (!search) return true;
				const targets = [
					decision.value,
					decision.scope,
					decision.scenario,
					decision.origin,
					decision.type,
					decision.reason ?? "",
				];
				return targets.some((value) => value.toLocaleLowerCase().includes(search));
			});
			const start = (page - 1) * pageSize;
			const hasNext = filtered.length > requestedEnd;
			res.status(200).send({
				items: filtered.slice(start, requestedEnd),
				limit: LAPI_PAGE_MAX_ITEMS,
				truncated: decisions.length >= fetchLimit,
				page,
				page_size: pageSize,
				has_next: hasNext,
				matched: filtered.length,
			});
		});

	router
		.route("/decisions/delete")
		.options((_, res) => res.sendStatus(204))
		.all(jwtdecode)
		.post(async (req, res) => {
			if (!(await requireAdmin(res))) {
				res.status(403).send({ error: { message: "access.denied" } });
				return;
			}

			const id = parseCrowdsecDecisionId(req.body?.id);
			if (!id) {
				res.status(400).send({ error: { message: "crowdsec.invalid-target" } });
				return;
			}

			// Record the operator's intent before changing CrowdSec. If this insert
			// fails, the external delete is not attempted.
			const auditEntry = await internalAuditLog.add(res.locals.access, {
				action: "delete-requested",
				object_type: "crowdsec-decision",
				object_id: id,
				meta: { decisionId: id, status: "requested" },
			});

			let result;
			try {
				result = await lapiMachineFetch(`/v1/decisions/${id}`, "DELETE");
			} catch (err) {
				try {
					await auditEntry.$query().patch({
						action: "delete-failed",
						meta: {
							decisionId: id,
							status: "failed",
							error: err.public ? err.message : "crowdsec.lapi-error",
						},
					});
				} catch (auditErr) {
					logger.warn(`Could not finalize failed CrowdSec audit entry ${auditEntry.id}: ${auditErr}`);
				}
				throw err;
			}

			const nbDeleted = String(result?.nbDeleted ?? "0");
			let auditLogged = true;
			try {
				await auditEntry.$query().patch({
					action: "deleted",
					meta: { decisionId: id, status: "deleted", nbDeleted },
				});
			} catch (auditErr) {
				auditLogged = false;
				logger.warn(`Could not finalize successful CrowdSec audit entry ${auditEntry.id}: ${auditErr}`);
			}

			res.status(200).send({ nbDeleted, audit_logged: auditLogged });
		});

	// manual ban: the LAPI accepts an alert wrapper whose decision carries
	// origin "cscli", so the ban appears like a cscli decisions add - the same
	// pattern the crowdsec cli and other dashboards use
	router
		.route("/decisions")
		.options((_, res) => res.sendStatus(204))
		.all(jwtdecode)
		.post(async (req, res) => {
			if (!(await requireAdmin(res))) {
				res.status(403).send({ error: { message: "access.denied" } });
				return;
			}

			const { value, duration, type, reason } = req.body ?? {};
			const errors = validateManualBan({ value, duration, type, reason });
			if (errors.length > 0) {
				res.status(400).send({ error: { message: "crowdsec.invalid-ban-input", fields: errors } });
				return;
			}
			if (!manualBanTypeAvailable(type, CAPTCHA_ENABLED)) {
				// without a configured Recaptcha site key the captcha plugin never
				// loads, so a captcha decision would be stored but never enforced
				res.status(400).send({ error: { message: "crowdsec.captcha-unavailable" } });
				return;
			}

			// Record the operator's intent before changing CrowdSec.
			const auditEntry = await internalAuditLog.add(res.locals.access, {
				action: "create",
				object_type: "crowdsec-decision",
				object_id: 0,
				meta: { value, duration, type, reason, status: "requested", manual: true },
			});

			const now = new Date().toISOString();
			// ip scope for plain addresses, range scope for cidr targets
			const scope = value.includes("/") ? "range" : "ip";
			const payload = [
				{
					scenario: MANUAL_BAN_SCENARIO,
					message: reason ? `Manual ban from NPMplus: ${reason}` : "Manual ban from NPMplus",
					events_count: 1,
					start_at: now,
					stop_at: now,
					capacity: 0,
					leakspeed: "0",
					simulated: false,
					events: [],
					scenario_hash: "",
					scenario_version: "",
					source: { scope, value },
					decisions: [
						{
							type,
							duration,
							value,
							scope,
							origin: "cscli",
							scenario: MANUAL_BAN_SCENARIO,
						},
					],
				},
			];

			let result;
			try {
				result = await lapiMachineFetch("/v1/alerts", "POST", true, { body: payload });
			} catch (err) {
				try {
					await auditEntry.$query().patch({
						action: "create-failed",
						meta: {
							value,
							duration,
							type,
							reason,
							status: "failed",
							error: err.public ? err.message : "crowdsec.lapi-error",
						},
					});
				} catch (auditErr) {
					logger.warn(`Could not finalize failed CrowdSec audit entry ${auditEntry.id}: ${auditErr}`);
				}
				throw err;
			}

			let auditLogged = true;
			try {
				await auditEntry.$query().patch({
					action: "created",
					object_id: 0,
					meta: { value, duration, type, reason, status: "created", manual: true },
				});
			} catch (auditErr) {
				auditLogged = false;
				logger.warn(`Could not finalize successful CrowdSec audit entry ${auditEntry.id}: ${auditErr}`);
			}

			res.status(200).send({ created: true, audit_logged: auditLogged, result });
		});

	// the manual ban form asks before offering captcha: the option stays disabled
	// until the operator declares a Recaptcha site key configured (CROWDSEC_CAPTCHA_ENABLED)
	router
		.route("/captcha-status")
		.options((_, res) => res.sendStatus(204))
		.all(jwtdecode)
		.get(async (_req, res) => {
			if (!(await requireAdmin(res))) {
				res.status(403).send({ error: { message: "access.denied" } });
				return;
			}
			res.status(200).send({ available: CAPTCHA_ENABLED });
		});
}
