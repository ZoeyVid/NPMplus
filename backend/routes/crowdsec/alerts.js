import { lapiMachineFetch } from "../../internal/crowdsec.js";
import { scanAlertHistory } from "../../internal/crowdsec-history.js";
import { filterCrowdsecAlerts, isAttackAlert, normalizeCrowdsecAlerts } from "../../lib/crowdsec-contract.js";
import jwtdecode from "../../lib/express/jwt-decode.js";
import {
	alertTime,
	HISTORY_MAX_ITEMS,
	HISTORY_PAGE_SIZE_DEFAULT,
	HISTORY_PAGE_SIZE_MAX,
	HISTORY_WINDOW_HOURS_DEFAULT,
	HISTORY_WINDOW_HOURS_MAX,
	LAPI_ALERT_LIMIT,
	queryInteger,
	queryString,
	readAlertsSample,
	readContract,
	requireAdmin,
	SCOPE_PATTERN,
} from "./shared.js";

export function registerAlerts(router) {
	router
		.route("/alerts")
		.options((_, res) => res.sendStatus(204))
		.all(jwtdecode)
		.get(async (req, res) => {
			if (!(await requireAdmin(res))) {
				res.status(403).send({ error: { message: "access.denied" } });
				return;
			}

			const { scope, value } = req.query;
			if (
				typeof scope !== "string" ||
				!SCOPE_PATTERN.test(scope) ||
				typeof value !== "string" ||
				value.length === 0 ||
				value.length > 512
			) {
				res.status(400).send({ error: { message: "crowdsec.invalid-target" } });
				return;
			}

			// one more than the cap: the LAPI hands back a bounded newest-first page
			// with no total, so the extra row is what tells the operator the list is
			// incomplete rather than the whole history of this address
			const query = new URLSearchParams({
				scope,
				value,
				limit: String(LAPI_ALERT_LIMIT + 1),
				with_decisions: "false",
			});
			const payload = await lapiMachineFetch(`/v1/alerts?${query}`);
			const alerts = readContract(normalizeCrowdsecAlerts, payload, "alerts");
			res.status(200).send({
				items: alerts.slice(0, LAPI_ALERT_LIMIT),
				limit: LAPI_ALERT_LIMIT,
				truncated: alerts.length > LAPI_ALERT_LIMIT,
			});
		});

	// Paginated alert history. CrowdSec's LAPI exposes a bounded newest-first
	// list rather than an offset cursor, so each page requests only the prefix it
	// needs and reports when the configured safety cap prevents deeper browsing.
	router
		.route("/history/alerts")
		.options((_, res) => res.sendStatus(204))
		.all(jwtdecode)
		.get(async (req, res) => {
			if (!(await requireAdmin(res))) {
				res.status(403).send({ error: { message: "access.denied" } });
				return;
			}

			const page = queryInteger(req.query.page, 1, 1, 1000);
			const pageSize = queryInteger(req.query.page_size, HISTORY_PAGE_SIZE_DEFAULT, 1, HISTORY_PAGE_SIZE_MAX);
			const windowHours = queryInteger(
				req.query.window_hours,
				HISTORY_WINDOW_HOURS_DEFAULT,
				1,
				HISTORY_WINDOW_HOURS_MAX,
			);
			const requestedEnd = page * pageSize;
			if (req.query.cursor === undefined && requestedEnd > HISTORY_MAX_ITEMS) {
				res.status(400).send({ error: { message: "crowdsec.page-too-deep" } });
				return;
			}
			const filters = {
				search: queryString(req.query.search),
				scenario: queryString(req.query.scenario),
				country: queryString(req.query.country, 8),
				target: queryString(req.query.target),
			};
			if (req.query.cursor !== undefined) {
				res.send(await scanAlertHistory({ windowHours, filters, cursor: req.query.cursor }));
				return;
			}
			// Filtering sync/simulated/manual alerts can remove any prefix. Fetch
			// one bounded sample so a short page cannot hide later attack records.
			const fetchLimit = HISTORY_MAX_ITEMS + 1;
			const sample = await readAlertsSample(windowHours, fetchLimit);
			const normalized = readContract(normalizeCrowdsecAlerts, sample.items, "history");
			const normalizedCount = normalized.length;
			const alerts = normalized
				.slice(0, HISTORY_MAX_ITEMS)
				// the activity feed is an attack feed: blocklist syncs are noise here too
				.filter(isAttackAlert)
				.filter((alert) => {
					const timestamp = Date.parse(alertTime(alert));
					return timestamp >= Date.now() - windowHours * 3600_000 && timestamp <= Date.now();
				})
				.sort((a, b) => Date.parse(alertTime(b)) - Date.parse(alertTime(a)) || b.id - a.id);
			const filtered = filterCrowdsecAlerts(alerts, filters);
			const start = (page - 1) * pageSize;
			res.status(200).send({
				items: filtered.slice(start, requestedEnd),
				page,
				page_size: pageSize,
				has_next: filtered.length > requestedEnd,
				matched: filtered.length,
				window_hours: windowHours,
				truncated: normalizedCount >= fetchLimit || sample.fallback,
			});
		});
}
