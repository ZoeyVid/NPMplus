import { canonicalIp, readReport } from "../../internal/anubis-reporting.js";
import { fetchCrowdsec, lapiFetch, readHoneypotBridge, readRecentHoneypotIps } from "../../internal/crowdsec.js";
import { normalizeCrowdsecDecisions } from "../../lib/crowdsec-contract.js";
import jwtdecode from "../../lib/express/jwt-decode.js";
import { debug, express as logger } from "../../logger.js";
import {
	ANUBIS_TIMEOUT_MS,
	ANUBIS_UPSTREAM,
	HONEYPOT_SCENARIO,
	INSIGHTS_WINDOW_OPTIONS,
	LAPI_HONEYPOT_LIMIT,
	LAPI_PAGE_MAX_ITEMS,
	LOCAL_DECISION_ORIGINS,
	queryInteger,
	readContract,
	requireAdmin,
} from "./shared.js";

export function registerAnubis(router) {
	router
		.route("/anubis-report")
		.options((_, res) => res.sendStatus(204))
		.all(jwtdecode)
		.get(async (req, res) => {
			if (!(await requireAdmin(res))) return res.status(403).send({ error: { message: "access.denied" } });
			const hours = queryInteger(req.query.window, 24, 1, 168);
			const [report, payload] = await Promise.all([
				readReport(
					INSIGHTS_WINDOW_OPTIONS.has(hours) ? hours : 24,
					queryInteger(req.query.page, 1, 1, 800),
					queryInteger(req.query.host_page, 1, 1, 10000),
				),
				lapiFetch(
					`/v1/decisions?scenarios_containing=${HONEYPOT_SCENARIO}&origins=${LOCAL_DECISION_ORIGINS.join(",")}&limit=501`,
				).catch(() => null),
			]);
			const decisions = payload ? readContract(normalizeCrowdsecDecisions, payload, "decisions") : null;
			const active = new Set(
				decisions
					?.slice(0, 500)
					.filter(
						(item) =>
							item.scenario === HONEYPOT_SCENARIO &&
							!item.simulated &&
							item.type === "ban" &&
							item.scope.toLowerCase() === "ip",
					)
					.map((item) => canonicalIp(item.value)),
			);
			for (const item of report.ledger.items) {
				if (active.has(item.ip)) item.activeBan = true;
				else if (decisions && decisions.length <= 500) item.activeBan = false;
				else item.activeBan = null;
			}
			return res.status(200).send(report);
		});

	router
		.route("/anubis")
		.options((_, res) => res.sendStatus(204))
		.all(jwtdecode)
		.get(async (_req, res) => {
			if (!(await requireAdmin(res))) {
				res.status(403).send({ error: { message: "access.denied" } });
				return;
			}

			const response = {
				checkedAt: new Date().toISOString(),
				configured: Boolean(ANUBIS_UPSTREAM),
				honeypot: {
					status: ANUBIS_UPSTREAM ? "waiting" : "disabled",
					decisionsAvailable: true,
					activeCount: null,
					truncated: false,
					items: [],
				},
				container: { up: null, error: null },
				recent: [],
			};

			// 1. active honeypot bans straight from the LAPI, filtered by scenario.
			//    run in parallel with the other probes; a LAPI outage must not hide
			//    the container state and vice versa.
			const probes = [];
			probes.push(
				lapiFetch(
					`/v1/decisions?scenarios_containing=${HONEYPOT_SCENARIO}&origins=${LOCAL_DECISION_ORIGINS.join(",")}&limit=${LAPI_PAGE_MAX_ITEMS + 1}`,
				)
					.then((payload) => {
						const sample = normalizeCrowdsecDecisions(payload);
						const decisions = sample
							.slice(0, LAPI_PAGE_MAX_ITEMS)
							.filter((decision) => decision.scenario === HONEYPOT_SCENARIO && !decision.simulated);
						response.honeypot = {
							...response.honeypot,
							activeCount: decisions.length,
							truncated: sample.length > LAPI_PAGE_MAX_ITEMS,
							itemsTruncated: decisions.length > LAPI_HONEYPOT_LIMIT,
							items: decisions.slice(0, LAPI_HONEYPOT_LIMIT),
						};
					})
					.catch((err) => {
						debug(logger, `Anubis honeypot decisions unavailable: ${err.message}`);
						response.honeypot.decisionsAvailable = false;
					}),
			);

			// 2. container health (only when wired up). anubis' /healthz lives on
			//    its separate metrics listener (:9090 by default) which this
			//    stack does not publish, so probing the auth_request upstream
			//    (the main :8923 listener) must treat ANY http response - even
			//    a 401/403 policy rejection or a redirect - as "the container is
			//    serving". only a network error/timeout means it is actually
			//    down, so follow no redirects and never throw on them.
			if (ANUBIS_UPSTREAM) {
				probes.push(
					(async () => {
						try {
							const upstreamResponse = await fetchCrowdsec(
								ANUBIS_UPSTREAM,
								{
									method: "GET",
									redirect: "manual",
									// This is an internal reachability probe, not a visitor request.
									// Anubis requires a client address before evaluating its policy.
									headers: { "X-Real-Ip": "127.0.0.1" },
								},
								ANUBIS_TIMEOUT_MS,
							);
							response.container.up = true;
							response.container.httpStatus = upstreamResponse.status;
							// HTTP headers prove reachability; a large/broken body must not
							// turn a responding service into a false network outage.
							upstreamResponse.body?.cancel().catch(() => {});
						} catch (err) {
							debug(logger, `Anubis upstream probe failed: ${err.message}`);
							response.container.up = false;
							response.container.error = "crowdsec.anubis-unreachable";
						}
					})(),
				);
			}

			// 3. recent honeypot catches from the log anubis writes on the shared
			//    data volume. the backend never writes it, it only reads.
			probes.push(
				readRecentHoneypotIps().then(({ status, items, log }) => {
					if (response.configured) response.honeypot.status = status;
					// newest-last from the log writer; the view wants newest-first
					response.recent = items.slice(-20).reverse();
					response.log = log ?? null;
				}),
			);
			probes.push(
				readHoneypotBridge().then((bridge) => {
					response.bridge = bridge;
				}),
			);

			// Every probe degrades independently so a CrowdSec outage cannot hide
			// Anubis reachability or honeypot-log readiness (and vice versa).
			await Promise.all(probes);
			res.status(200).send(response);
		});
}
