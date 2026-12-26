import { isIP } from "node:net";

const optionalString = (value) => (typeof value === "string" ? value : "");
const optionalFiniteNumber = (value) => {
	if (value === null || value === "" || typeof value === "undefined") return null;
	const number = typeof value === "number" ? value : Number(value);
	return Number.isFinite(number) ? number : null;
};

// manual ban input: an ip or a cidr range, the same targets crowdsec accepts
const PREFIX_RE = /^(?<number>0|[1-9]\d{0,2})$/u;
const DURATION_RE = /^(?<amount>[1-9][0-9]{0,18})(?<unit>ns|us|µs|ms|s|m|h|d)$/u;
const DURATION_NANOSECONDS = {
	ns: 1n,
	us: 1000n,
	µs: 1000n,
	ms: 1000000n,
	s: 1000000000n,
	m: 60000000000n,
	h: 3600000000000n,
	d: 86400000000000n,
};
const BAN_TYPES = new Set(["ban", "captcha"]);
const REASONS_RE = /^[\w .,:;#@-]{1,64}$/u;
// The manual ban route stamps this scenario on both the alert and its decision
// (LAPI decisions carry no message field), so the reason join below can find
// the operator's text again instead of showing only the classifier tag.
const MANUAL_BAN_SCENARIO = "manual/web-ui";
const MANUAL_BAN_REASON_PREFIX_RE = /^Manual ban from NPMplus:\s*/u;
// captcha decisions are only enforceable when the deployment configured a
// Recaptcha site key for the bouncer's captcha plugin; without it the plugin
// fails to load and the decision would silently never fire
const manualBanTypeAvailable = (type, captchaEnabled) => type !== "captcha" || Boolean(captchaEnabled);
// Newest-first alerts win: a re-ban of the same target shows the latest reason.
const attachManualBanReasons = (decisions, alerts) => {
	if (!decisions.some((decision) => decision.scenario === MANUAL_BAN_SCENARIO)) return decisions;
	const reasons = new Map();
	for (const alert of alerts ?? []) {
		if (alert.scenario !== MANUAL_BAN_SCENARIO) continue;
		const message = typeof alert.message === "string" ? alert.message.replace(MANUAL_BAN_REASON_PREFIX_RE, "") : "";
		if (!message) continue;
		const key = `${(alert.source?.scope ?? "").toLowerCase()}:${alert.source?.value ?? ""}`;
		if (!reasons.has(key)) reasons.set(key, message);
	}
	if (reasons.size === 0) return decisions;
	return decisions.map((decision) => {
		if (decision.scenario !== MANUAL_BAN_SCENARIO) return decision;
		const reason = reasons.get(`${decision.scope.toLowerCase()}:${decision.value}`);
		return reason ? { ...decision, reason } : decision;
	});
};
const PROMETHEUS_LINE_SPLIT_RE = /\r?\n/u;
const PROMETHEUS_SAMPLE_RE =
	/^(?<metric>[a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{(?<labels>.*)\})?\s+(?<value>[^\s]+)(?:\s+\d+)?$/u;
const LOCAL_DECISION_ORIGINS = new Set(["crowdsec", "cscli", "cscli-import"]);
const COMMUNITY_DECISION_ORIGINS = new Set(["capi", "lists"]);
const ALERT_FIELD_TOKEN_RE = /^(?<field>scenario|country|ip|target|asn|machine):(?<rest>.*)$/u;
const WHITESPACE_RE = /\s+/u;
const QUOTE_RE = /^["']|["']$/gu;

const parseCrowdsecDecisionId = (value) => {
	const id = typeof value === "number" ? value : Number(value);
	return Number.isSafeInteger(id) && id > 0 ? id : null;
};

const validateManualBan = ({ value, duration, type = "ban", reason = "" }) => {
	const errors = [];
	const parts = typeof value === "string" ? value.split("/") : [];
	const family = parts[0] && !parts[0].includes("%") ? isIP(parts[0]) : 0;
	if (
		!family ||
		parts.length > 2 ||
		(parts.length === 2 && (!PREFIX_RE.test(parts[1]) || Number(parts[1]) > (family === 4 ? 32 : 128)))
	) {
		errors.push("value");
	}
	const parsedDuration = typeof duration === "string" ? DURATION_RE.exec(duration) : null;
	if (!parsedDuration || BigInt(parsedDuration[1]) * DURATION_NANOSECONDS[parsedDuration[2]] > 9223372036854775807n) {
		errors.push("duration");
	}
	if (typeof type !== "string" || !BAN_TYPES.has(type)) {
		errors.push("type");
	}
	if (typeof reason !== "string" || (reason && !REASONS_RE.test(reason))) {
		errors.push("reason");
	}
	return errors;
};

// per-event meta keys that are safe and useful to show an operator: they
// describe the attacker and the request, never payloads or secrets
const EVENT_META_KEYS = new Set([
	"source_ip",
	"source_rdns",
	"source_as_number",
	"source_as_name",
	"source_range",
	"source_country",
	"target_uri",
	"target_fqdn",
	"target_host",
	"method",
	"http_user_agent",
	"service",
	"log_type",
	"rule_name",
	"uri",
]);

const EVENT_LIMIT = 10;
const URI_SUFFIX_RE = /[?#]/u;
// The LAPI serialises per-event timestamps with Go's time.Time String()
// ("2026-09-20 03:02:35.123456789 +0000 UTC"), which is not RFC3339. date-fns
// parseISO rejects it and formatDateTime then echoes the raw string, so the
// event line read "2026-09-20 03:02:35 +0000 UTC" beside a window rendered
// "Sep 19, 2026, 21:02:35" - one instant shown as two different days.
// Normalise at this boundary so every reader gets a parseable value. Go appends
// the zone name, which is not always "UTC" (a LAPI left on local time prints
// "CEST" and friends), so accept either shape rather than only "UTC".
const GO_TIME_RE =
	/^(?<date>\d{4}-\d{2}-\d{2}) (?<time>\d{2}:\d{2}:\d{2}(?:\.\d+)?) (?<tzHours>[+-]\d{2})(?<tzMinutes>\d{2})(?: [A-Za-z]+)?$/u;
const rfc3339Timestamp = (value) => {
	const parts = GO_TIME_RE.exec(value);
	return parts ? `${parts[1]}T${parts[2]}${parts[3]}:${parts[4]}` : value;
};

const normalizeEvent = (event) => {
	if (!event || typeof event !== "object") return null;
	const meta = [];
	if (Array.isArray(event.meta)) {
		for (const item of event.meta) {
			if (!item || typeof item !== "object") continue;
			const key = typeof item.key === "string" ? item.key : "";
			const value = typeof item.value === "string" ? item.value : "";
			if (!EVENT_META_KEYS.has(key) || !value) continue;
			// hard cap each value: long user agents or uris must not bloat the page
			// Request query strings and fragments can carry credentials. Native
			// AppSec events call this field uri; log-based events use target_uri.
			const safeValue = key === "uri" || key === "target_uri" ? value.split(URI_SUFFIX_RE, 1)[0] : value;
			meta.push({ key, value: safeValue.slice(0, 512) });
			if (meta.length >= 32) break;
		}
	}
	const timestamp = typeof event.timestamp === "string" ? rfc3339Timestamp(event.timestamp) : "";
	return { timestamp, meta };
};

const normalizeCrowdsecDecisions = (payload) => {
	if (payload === null || typeof payload === "undefined") return [];
	if (!Array.isArray(payload)) throw new TypeError("CrowdSec decisions response is not an array");

	return payload.map((decision) => {
		if (!decision || typeof decision !== "object") {
			throw new TypeError("CrowdSec decision is not an object");
		}
		const id = parseCrowdsecDecisionId(decision.id);
		if (!id || typeof decision.value !== "string" || decision.value.length === 0) {
			throw new TypeError("CrowdSec decision is missing its id or value");
		}

		return {
			id,
			uuid: optionalString(decision.uuid),
			scope: optionalString(decision.scope) || "Ip",
			value: decision.value,
			type: optionalString(decision.type),
			origin: optionalString(decision.origin),
			scenario: optionalString(decision.scenario),
			duration: optionalString(decision.duration),
			created_at: optionalString(decision.created_at),
			until: optionalString(decision.until),
			simulated: decision.simulated === true,
		};
	});
};

const normalizeCrowdsecAlerts = (payload, { eventOffset = 0, eventLimit = EVENT_LIMIT } = {}) => {
	if (payload === null || typeof payload === "undefined") return [];
	if (!Array.isArray(payload)) throw new TypeError("CrowdSec alerts response is not an array");

	return payload.map((alert) => {
		if (!alert || typeof alert !== "object") {
			throw new TypeError("CrowdSec alert is not an object");
		}
		const id = parseCrowdsecDecisionId(alert.id);
		if (!id) throw new TypeError("CrowdSec alert is missing its id");

		const eventsCount = Number(alert.events_count);
		const events = [];
		if (Array.isArray(alert.events)) {
			for (const event of alert.events.slice(eventOffset, eventOffset + eventLimit)) {
				const normalized = normalizeEvent(event);
				if (normalized) events.push(normalized);
			}
		}
		return {
			id,
			scenario: optionalString(alert.scenario),
			kind: optionalString(alert.kind),
			message: optionalString(alert.message),
			start_at: optionalString(alert.start_at),
			stop_at: optionalString(alert.stop_at),
			created_at: optionalString(alert.created_at),
			machine_id: optionalString(alert.machine_id),
			simulated: alert.simulated === true,
			events_count: Number.isSafeInteger(eventsCount) && eventsCount >= 0 ? eventsCount : 0,
			// attacker identity as recorded by the local agent: geo/ASN only
			source: {
				ip: optionalString(alert.source?.ip),
				scope: optionalString(alert.source?.scope),
				value: optionalString(alert.source?.value),
				country: optionalString(alert.source?.cn),
				as_number: optionalString(alert.source?.as_number),
				as_name: optionalString(alert.source?.as_name),
				range: optionalString(alert.source?.range),
				rdns: optionalString(alert.source?.rdns),
				latitude: coordinate(alert.source?.latitude, 90),
				longitude: coordinate(alert.source?.longitude, 180),
			},
			events,
		};
	});
};

const crowdsecAlertTarget = (alert) => {
	for (const key of ["target_host", "target_fqdn", "target_uri", "uri"]) {
		for (const event of alert.events ?? []) {
			const match = event.meta?.find((meta) => meta.key === key && meta.value);
			if (match) return match.value;
		}
	}
	return "";
};

const filterCrowdsecAlerts = (alerts, { search = "", scenario = "", country = "", target = "" } = {}) => {
	const tokens = optionalString(search).trim().toLocaleLowerCase().split(WHITESPACE_RE).filter(Boolean);
	const fieldFilters = [];
	const words = [];
	for (const token of tokens) {
		const match = ALERT_FIELD_TOKEN_RE.exec(token);
		const needle = match?.[2]?.replace(QUOTE_RE, "");
		if (match && needle) fieldFilters.push({ field: match[1], needle });
		else words.push(token);
	}
	const scenarioNeedle = optionalString(scenario).trim().toLocaleLowerCase();
	const countryNeedle = optionalString(country).trim().toLocaleLowerCase();
	const targetNeedle = optionalString(target).trim().toLocaleLowerCase();

	return alerts.filter((alert) => {
		const alertTarget = crowdsecAlertTarget(alert);
		if (scenarioNeedle && alert.scenario.toLocaleLowerCase() !== scenarioNeedle) return false;
		if (countryNeedle && alert.source.country.toLocaleLowerCase() !== countryNeedle) return false;
		if (targetNeedle && !alertTarget.toLocaleLowerCase().includes(targetNeedle)) return false;
		const searchable = [
			String(alert.id),
			alert.scenario,
			alert.message,
			alert.source.ip,
			alert.source.value,
			alert.source.country,
			alert.source.as_name,
			alert.source.as_number,
			alert.source.rdns,
			alert.machine_id,
			alertTarget,
		];
		for (const { field, needle } of fieldFilters) {
			const value = {
				scenario: alert.scenario,
				country: alert.source.country,
				ip: alert.source.ip || alert.source.value,
				target: alertTarget,
				asn: `${alert.source.as_name} ${alert.source.as_number}`,
				machine: alert.machine_id,
			}[field];
			if (!optionalString(value).toLocaleLowerCase().includes(needle)) return false;
		}
		return words.every((word) =>
			searchable.some((value) => optionalString(value).toLocaleLowerCase().includes(word)),
		);
	});
};

const parsePrometheusLabels = (raw = "") => {
	const labels = {};
	for (const match of raw.matchAll(/(?<key>[a-zA-Z_][a-zA-Z0-9_]*)="(?<value>(?:\\.|[^"\\])*)"/gu)) {
		labels[match[1]] = match[2].replace(/\\n/gu, "\n").replace(/\\"/gu, '"').replace(/\\\\/gu, "\\");
	}
	return labels;
};

// Parse only the Prometheus text exposition primitives used by CrowdSec.
// Comments, malformed rows and non-finite values are ignored.
const parsePrometheusText = (text) => {
	const samples = [];
	for (const line of String(text).split(PROMETHEUS_LINE_SPLIT_RE)) {
		if (!line || line.startsWith("#")) continue;
		const match = PROMETHEUS_SAMPLE_RE.exec(line);
		if (!match) continue;
		const value = Number(match[3]);
		if (!Number.isFinite(value)) continue;
		samples.push({ name: match[1], labels: parsePrometheusLabels(match[2]), value });
	}
	return samples;
};

const summarizeCrowdsecMetrics = (samples) => {
	const sum = (name) =>
		samples.filter((sample) => sample.name === name).reduce((total, sample) => total + sample.value, 0);
	const has = (name) => samples.some((sample) => sample.name === name);
	const optionalSum = (name) => (has(name) ? sum(name) : null);
	const ratio = (numerator, denominator) => (numerator !== null && denominator > 0 ? numerator / denominator : null);
	// Parser counters count source events; node counters count parser-node
	// evaluations and may count one event multiple times. Never mix families.
	const parserPrefix = has("cs_parser_hits_total") ? "cs_parser" : "cs_node";
	const parserHits = optionalSum(`${parserPrefix}_hits_total`);
	const parserOk = optionalSum(`${parserPrefix}_hits_ok_total`);
	const lapiCount = sum("cs_lapi_request_duration_seconds_count");
	const parsingCount = sum("cs_parsing_time_seconds_count");
	const appsecRequests = optionalSum("cs_appsec_reqs_total");
	const appsecBlocked = appsecRequests === null ? null : sum("cs_appsec_block_total");
	const activeDecisionSamples = samples.filter((sample) => sample.name === "cs_active_decisions");
	const hasDecisionOriginLabels = activeDecisionSamples.some((sample) => optionalString(sample.labels?.origin));
	const decisionOriginCounts = new Map();
	for (const sample of activeDecisionSamples) {
		const origin = optionalString(sample.labels?.origin).toLocaleLowerCase() || "unknown";
		decisionOriginCounts.set(origin, (decisionOriginCounts.get(origin) ?? 0) + sample.value);
	}
	// Bot challenge funnel (appsec-bot-challenge collection): counters exist only
	// once the runtime has served that stage, so an absent family is presence
	// information (challenge not wired or never used), not a zero.
	const botNames = [
		"cs_appsec_challenge_requested_total",
		"cs_appsec_challenge_submitted_total",
		"cs_appsec_challenge_accepted_total",
		"cs_appsec_challenge_rejected_total",
		"cs_appsec_challenge_exempt_total",
	];
	const botChallengePresent = samples.some((sample) => botNames.includes(sample.name));
	const exemptReasonCounts = new Map();
	// rejected_total carries a kind label: protocol=crypto/PoW failure,
	// submission=RejectSubmission (the scored verdict on a submitted proof),
	// cookie=invalid INCOMING cookie (replayed/expired/stale-epoch). Cookie
	// rejects say nothing about submission validation — folding them into the
	// rejected share turns benign cookie churn into a fake "browsers judged
	// like bots" signal (observed live: 2 cookie rejects vs 2 accepted
	// submissions rendering 100%). Unlabeled samples predate the kind label and
	// read as submission-stage, matching the legacy total's meaning.
	const rejectedKindCounts = new Map();
	for (const sample of samples) {
		if (sample.name === "cs_appsec_challenge_exempt_total") {
			const reason = optionalString(sample.labels?.reason).toLocaleLowerCase() || "unknown";
			exemptReasonCounts.set(reason, (exemptReasonCounts.get(reason) ?? 0) + sample.value);
		} else if (sample.name === "cs_appsec_challenge_rejected_total") {
			const kind = optionalString(sample.labels?.kind).toLocaleLowerCase() || "submission";
			rejectedKindCounts.set(kind, (rejectedKindCounts.get(kind) ?? 0) + sample.value);
		}
	}
	const submissionRejected =
		rejectedKindCounts.size > 0
			? [...rejectedKindCounts.entries()]
					.filter(([kind]) => kind !== "cookie")
					.reduce((total, [, value]) => total + value, 0)
			: null;
	const countOrigins = (origins) =>
		[...decisionOriginCounts.entries()]
			.filter(([origin]) => origins.has(origin))
			.reduce((total, [, value]) => total + value, 0);

	return {
		active_decisions:
			activeDecisionSamples.length > 0
				? activeDecisionSamples.reduce((total, sample) => total + sample.value, 0)
				: null,
		local_active_decisions: hasDecisionOriginLabels ? countOrigins(LOCAL_DECISION_ORIGINS) : null,
		community_active_decisions: hasDecisionOriginLabels ? countOrigins(COMMUNITY_DECISION_ORIGINS) : null,
		decision_origins: [...decisionOriginCounts.entries()]
			.map(([name, count]) => ({ name, count }))
			.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
		alerts: optionalSum("cs_alerts"),
		appsec_metrics_present: appsecRequests !== null,
		appsec_requests: appsecRequests,
		appsec_blocked: appsecBlocked,
		appsec_passed: appsecRequests === null ? null : Math.max(0, appsecRequests - appsecBlocked),
		appsec_block_rate: ratio(appsecBlocked, appsecRequests),
		bouncer_requests: optionalSum("cs_lapi_bouncer_requests_total"),
		// Non-empty LAPI replies, including UI bouncer reads. This is neither
		// blocked traffic nor proof of current proxy/firewall enforcement.
		bouncer_decision_hits: optionalSum("cs_lapi_decisions_ok_total"),
		machine_requests: optionalSum("cs_lapi_machine_requests_total"),
		parser_hits: parserHits,
		parser_metric_scope: parserPrefix === "cs_parser" ? "events" : "nodes",
		parser_success_rate: ratio(parserOk, parserHits),
		whitelist_hits: optionalSum("cs_node_wl_hits_ok_total"),
		average_lapi_ms: ratio(sum("cs_lapi_request_duration_seconds_sum") * 1000, lapiCount),
		average_parsing_ms: ratio(sum("cs_parsing_time_seconds_sum") * 1000, parsingCount),
		bot_challenge_metrics_present: botChallengePresent,
		bot_requested: botChallengePresent ? optionalSum("cs_appsec_challenge_requested_total") : null,
		bot_submitted: botChallengePresent ? optionalSum("cs_appsec_challenge_submitted_total") : null,
		bot_accepted: botChallengePresent ? optionalSum("cs_appsec_challenge_accepted_total") : null,
		bot_rejected: botChallengePresent ? optionalSum("cs_appsec_challenge_rejected_total") : null,
		bot_submission_rejected: botChallengePresent ? submissionRejected : null,
		bot_exempt: botChallengePresent ? optionalSum("cs_appsec_challenge_exempt_total") : null,
		bot_exempt_reasons: [...exemptReasonCounts.entries()]
			.map(([name, count]) => ({ name, count }))
			.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
	};
};

// community blocklist syncs arrive as alerts with the literal scenario
// "update : +N/-M IPs" (origin capi) - they are bookkeeping, not attacks,
// so the dashboard keeps them out of attack counts and rankings
const BLOCKLIST_SYNC_SCENARIO_RE = /^update : \+\d+\/-\d+ IPs$/u;
const isBlocklistSyncAlert = (alert) => BLOCKLIST_SYNC_SCENARIO_RE.test(alert?.scenario ?? "");
const MANUAL_SCENARIO_RE = /^manual '/iu;
const isAttackAlert = (alert) =>
	!alert.simulated &&
	!isBlocklistSyncAlert(alert) &&
	alert.scenario !== "manual/web-ui" &&
	!MANUAL_SCENARIO_RE.test(alert.scenario) &&
	!["capi", "papi"].includes(alert.kind) &&
	(alert.kind !== "cscli" || alert.scenario === "anubis-honeypot");
const coordinate = (value, limit) => {
	const number = optionalFiniteNumber(value);
	return number !== null && Math.abs(number) <= limit ? number : null;
};

const CRS_NATIVE_ID = /^9\d{5}$/u;
// CRS observations have their own panel; keep other rule matches here, including
// custom CRS in-band matches. Do not duplicate out-of-band CRS bookkeeping.
const summarizeAppsecRules = (samples, limit = 10) => {
	const counts = new Map();
	for (const sample of samples) {
		if (sample.name !== "cs_appsec_rule_hits") continue;
		const rule = optionalString(sample.labels?.rule_name);
		if (!rule) continue;
		if (sample.labels?.type === "outofband" && CRS_NATIVE_ID.test(rule)) continue;
		counts.set(rule, (counts.get(rule) ?? 0) + sample.value);
	}
	return [...counts.entries()]
		.map(([name, count]) => ({ name, count }))
		.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
		.slice(0, limit);
};

// Keep the two evaluation bands separate: an out-of-band match is not a
// blocked request. Count attack-pattern rules, not CRS bookkeeping.
// Initialization, anomaly-score evaluation and correlation rules are diagnostics,
// not additional attack-pattern detections (901xxx, 949xxx, 959xxx, 980xxx).
const CRS_RULE_ID = /^9(?:[1-3]\d|4[0-8]|5[0-8])\d{3}$/u;
const summarizeCrsRules = (samples) => {
	const counts = { inband: new Map(), outofband: new Map() };
	for (const sample of samples) {
		const band = sample.labels?.type;
		const rule = sample.labels?.rule_name;
		if (
			sample.name !== "cs_appsec_rule_hits" ||
			!["inband", "outofband"].includes(band) ||
			!CRS_RULE_ID.test(rule ?? "") ||
			!Number.isFinite(sample.value) ||
			sample.value < 0
		)
			continue;
		counts[band].set(rule, (counts[band].get(rule) ?? 0) + sample.value);
	}
	const rows = (band) => [...counts[band]].map(([name, count]) => ({ name, count }));
	const observations = rows("outofband");
	return {
		crs_observation_hits: observations.reduce((total, row) => total + row.count, 0),
		crs_inband_hits: rows("inband").reduce((total, row) => total + row.count, 0),
		crs_rules: observations.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, 10),
	};
};

export {
	attachManualBanReasons,
	crowdsecAlertTarget,
	filterCrowdsecAlerts,
	isAttackAlert,
	isBlocklistSyncAlert,
	MANUAL_BAN_SCENARIO,
	manualBanTypeAvailable,
	normalizeCrowdsecAlerts,
	normalizeCrowdsecDecisions,
	parseCrowdsecDecisionId,
	parsePrometheusText,
	summarizeAppsecRules,
	summarizeCrowdsecMetrics,
	summarizeCrsRules,
	validateManualBan,
};
