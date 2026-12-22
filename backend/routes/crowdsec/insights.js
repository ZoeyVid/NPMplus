import { LAPI_USER_AGENT, lapiFetch, readAppsecConfiguration } from "../../internal/crowdsec.js";
import { getHomeLocation } from "../../internal/home-location.js";
import { readTelemetry } from "../../internal/security-telemetry.js";
import { fetchWithTimeout, readBoundedText } from "../../lib/bounded-fetch.js";
import {
	crowdsecAlertTarget,
	isAttackAlert,
	normalizeCrowdsecAlerts,
	normalizeCrowdsecDecisions,
	parsePrometheusText,
	summarizeAppsecRules,
	summarizeCrowdsecMetrics,
	summarizeCrsRules,
} from "../../lib/crowdsec-contract.js";
import jwtdecode from "../../lib/express/jwt-decode.js";
import { debug, express as logger } from "../../logger.js";
import {
	activityBuckets,
	alertTime,
	attackSpike,
	CROWDSEC_METRICS_URL,
	HONEYPOT_SCENARIO,
	INSIGHTS_ALERT_LIMIT,
	INSIGHTS_WINDOW_HOURS,
	INSIGHTS_WINDOW_OPTIONS,
	LAPI_PAGE_MAX_ITEMS,
	LOCAL_DECISION_ORIGINS,
	METRICS_MAX_RESPONSE_BYTES,
	METRICS_TIMEOUT_MS,
	queryInteger,
	readAlertsSample,
	readContract,
	requireAdmin,
	topCounts,
} from "./shared.js";

export function registerInsights(router) {
	// Live analytics over a caller-selected, bounded window. This remains a
	// read-only view over LAPI: no second database and no duplicate source of truth.
	router
		.route("/insights")
		.options((_, res) => res.sendStatus(204))
		.all(jwtdecode)
		.get(async (req, res) => {
			if (!(await requireAdmin(res))) {
				res.status(403).send({ error: { message: "access.denied" } });
				return;
			}

			const requestedWindow = queryInteger(req.query.window_hours, INSIGHTS_WINDOW_HOURS, 1, 168);
			const windowHours = INSIGHTS_WINDOW_OPTIONS.has(requestedWindow) ? requestedWindow : INSIGHTS_WINDOW_HOURS;
			const localDecisionQuery = new URLSearchParams({
				limit: String(LAPI_PAGE_MAX_ITEMS + 1),
				origins: LOCAL_DECISION_ORIGINS.join(","),
			});
			const [sample, decisionPayload] = await Promise.all([
				readAlertsSample(windowHours, INSIGHTS_ALERT_LIMIT + 1),
				lapiFetch(`/v1/decisions?${localDecisionQuery}`).catch((err) => {
					debug(logger, `CrowdSec active decision count unavailable: ${err.message}`);
					return null;
				}),
			]);
			// the attack map flies meteors from the origins toward the instance, so
			// it needs to know where the instance is; null just means the map
			// degrades to marking the origins only
			const home = await getHomeLocation();
			const normalizedAlerts = readContract(normalizeCrowdsecAlerts, sample.items, "insights");
			// blocklist syncs are bookkeeping, not attacks: they never appear in
			// attack stats, but truncation still reflects the raw sample size
			const now = Date.now();
			const alerts = normalizedAlerts
				.slice(0, INSIGHTS_ALERT_LIMIT)
				.filter(isAttackAlert)
				.filter((alert) => {
					const timestamp = Date.parse(alertTime(alert));
					return timestamp >= now - windowHours * 3600_000 && timestamp <= now;
				});
			// attacker-influenced values (a Host header, a request URI) are used as
			// keys here, so the maps must not inherit Object.prototype: "constructor"
			// would otherwise seed a bogus row with a string count
			const countries = Object.create(null);
			const asns = Object.create(null);
			const ips = Object.create(null);
			const scenarios = Object.create(null);
			const targets = Object.create(null);
			const locationCounts = new Map();
			for (const alert of alerts) {
				if (alert.scenario) scenarios[alert.scenario] = (scenarios[alert.scenario] ?? 0) + 1;
				const country = alert.source?.country;
				if (country) countries[country] = (countries[country] ?? 0) + 1;
				const asn = alert.source?.as_name || (alert.source?.as_number ? `AS${alert.source.as_number}` : "");
				if (asn) asns[asn] = (asns[asn] ?? 0) + 1;
				const ip = alert.source?.ip || alert.source?.value;
				if (ip) ips[ip] = (ips[ip] ?? 0) + 1;
				const target = crowdsecAlertTarget(alert);
				if (target) targets[target] = (targets[target] ?? 0) + 1;
				if (alert.source?.latitude !== null && alert.source?.longitude !== null) {
					const key = `${alert.source.latitude},${alert.source.longitude},${country}`;
					const location = locationCounts.get(key) ?? {
						latitude: alert.source.latitude,
						longitude: alert.source.longitude,
						country: country || "",
						count: 0,
					};
					location.count += 1;
					locationCounts.set(key, location);
				}
			}
			const activity = activityBuckets(alerts, windowHours, now);
			const decisions =
				decisionPayload === null ? null : readContract(normalizeCrowdsecDecisions, decisionPayload, "insights");
			// honeypot bans arrive as origin "cscli" but get their own dashboard card;
			// keep them out of the local active-bans figure so the two never double-count
			const localDecisions =
				decisions === null
					? null
					: decisions
							.slice(0, LAPI_PAGE_MAX_ITEMS)
							.filter((decision) => decision.scenario !== HONEYPOT_SCENARIO && !decision.simulated);
			const activeDecisions = localDecisions === null ? null : localDecisions.length;
			const decisionsTruncated = decisions !== null && decisions.length > LAPI_PAGE_MAX_ITEMS;
			// a full sample means the buckets only cover the newest tail of the window,
			// so the spike baseline is structurally deflated - never call that a spike
			const sampled = normalizedAlerts.length > INSIGHTS_ALERT_LIMIT || sample.fallback;
			// Signal ids are stable per type, not per observation: the UI dedupes
			// notifications on them, so a count or bucket that changes between polls
			// must not re-announce an ongoing condition as if it were new.
			const signals = [];
			if (!sampled && attackSpike(activity))
				signals.push({ id: "attack-spike", severity: "warning", type: "attack-spike" });
			if (activeDecisions > 0 && !decisionsTruncated)
				signals.push({
					id: "active-bans",
					severity: "info",
					type: "active-bans",
					count: activeDecisions,
				});

			res.status(200).send({
				window_hours: windowHours,
				alert_count: alerts.length,
				active_decisions: activeDecisions,
				local_active_decisions: activeDecisions,
				local_active_decisions_truncated: decisionsTruncated,
				sampled,
				activity,
				home,
				locations: [...locationCounts.values()].sort((a, b) => b.count - a.count).slice(0, 100),
				signals,
				top_scenarios: topCounts(scenarios),
				top_countries: topCounts(countries),
				top_asns: topCounts(asns),
				top_ips: topCounts(ips),
				top_targets: topCounts(targets),
			});
		});

	router
		.route("/metrics")
		.options((_, res) => res.sendStatus(204))
		.all(jwtdecode)
		.get(async (_req, res) => {
			if (!(await requireAdmin(res))) {
				res.status(403).send({ error: { message: "access.denied" } });
				return;
			}
			const appsecConfiguration = await readAppsecConfiguration();
			if (!CROWDSEC_METRICS_URL) {
				res.status(200).send({
					available: false,
					error: "crowdsec.metrics-unconfigured",
					...appsecConfiguration,
				});
				return;
			}
			try {
				const response = await fetchWithTimeout(
					CROWDSEC_METRICS_URL,
					{
						headers: { "User-Agent": LAPI_USER_AGENT },
						redirect: "error",
					},
					METRICS_TIMEOUT_MS,
				);
				if (!response.ok) throw new Error(`HTTP ${response.status}`);
				const text = await readBoundedText(response, METRICS_MAX_RESPONSE_BYTES);
				const samples = parsePrometheusText(text);
				if (!samples.some((sample) => sample.name.startsWith("cs_")))
					throw new Error("No CrowdSec metric samples");
				res.status(200).send({
					available: true,
					...appsecConfiguration,
					...summarizeCrowdsecMetrics(samples),
					appsec_rules: summarizeAppsecRules(samples),
					...summarizeCrsRules(samples),
				});
			} catch (err) {
				debug(logger, `CrowdSec metrics unavailable: ${err}`);
				res.status(200).send({
					available: false,
					error: "crowdsec.metrics-unavailable",
					...appsecConfiguration,
				});
			}
		});

	router
		.route("/telemetry")
		.options((_, res) => res.sendStatus(204))
		.all(jwtdecode)
		.get(async (req, res) => {
			if (!(await requireAdmin(res))) {
				res.status(403).send({ error: { message: "access.denied" } });
				return;
			}
			const requested = queryInteger(req.query.window_hours, 24, 1, 168);
			res.send(await readTelemetry(INSIGHTS_WINDOW_OPTIONS.has(requested) ? requested : 24));
		});
}
