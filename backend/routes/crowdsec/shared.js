import process from "node:process";
import { rateLimit } from "express-rate-limit";
import { lapiMachineFetch, publicError, readCrowdsecJson } from "../../internal/crowdsec.js";
import { attachManualBanReasons, MANUAL_BAN_SCENARIO, normalizeCrowdsecAlerts } from "../../lib/crowdsec-contract.js";
import { debug, express as logger } from "../../logger.js";

const LAPI_DECISION_LIMIT = 200;
const LAPI_PAGE_MAX_ITEMS = 500;
const LOCAL_DECISION_ORIGINS = ["crowdsec", "cscli", "cscli-import"];
const COMMUNITY_DECISION_ORIGINS = ["capi", "lists"];
const LAPI_ALERT_LIMIT = 5;
const LAPI_HONEYPOT_LIMIT = 25;
const INSIGHTS_WINDOW_HOURS = 24;
const INSIGHTS_ALERT_LIMIT = 100;
// the lapi always attaches every event+meta to each alert (there is no lean
// fields option), so an insights sample runs to megabytes on an attacked box:
// the primary sample gets an oversized-read allowance, and an exceptionally
// heavy window degrades to a smaller sample instead of failing the card
const INSIGHTS_FALLBACK_ALERT_LIMIT = 25;
const INSIGHTS_FALLBACK_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const INSIGHTS_TOP_N = 5;
const INSIGHTS_WINDOW_OPTIONS = new Set([1, 6, 24, 168]);
const HISTORY_PAGE_SIZE_DEFAULT = 25;
const HISTORY_PAGE_SIZE_MAX = 100;
const HISTORY_MAX_ITEMS = 500;
const HISTORY_WINDOW_HOURS_DEFAULT = 24;
const HISTORY_WINDOW_HOURS_MAX = 24 * 30;
const HISTORY_MAX_RESPONSE_BYTES = 12 * 1024 * 1024;
const METRICS_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const METRICS_TIMEOUT_MS = 3000;
// captcha enforcement needs a Recaptcha site key in the bouncer's captcha
// plugin; without it a captcha decision is stored but never served, so the
// route refuses it unless the operator explicitly declares the key configured
const CAPTCHA_ENABLED = process.env.CROWDSEC_CAPTCHA_ENABLED === "true";
const SCOPE_PATTERN = /^[a-zA-Z]{1,32}$/u;
// one bounded alert fetch, best-effort: a missing machine key or an unavailable
// LAPI only means the reason column falls back to the scenario tag
const withManualBanReasons = async (decisions) => {
	if (!decisions.some((decision) => decision.scenario === MANUAL_BAN_SCENARIO)) return decisions;
	try {
		const alerts = readContract(
			normalizeCrowdsecAlerts,
			await lapiMachineFetch("/v1/alerts?limit=200&sort=DESC"),
			"alerts",
		);
		return attachManualBanReasons(decisions, alerts);
	} catch (err) {
		debug(logger, `Manual ban reasons unavailable: ${err.message}`);
		return decisions;
	}
};
const metricsUrlFromLapi = () => {
	try {
		const url = new URL(process.env.CROWDSEC_LAPI_URL || "http://127.0.0.1:8080");
		url.port = process.env.CROWDSEC_METRICS_PORT || "6060";
		url.pathname = "/metrics";
		url.search = "";
		return url.toString();
	} catch {
		return "";
	}
};
const configuredMetricsUrl = process.env.CROWDSEC_METRICS_URL || metricsUrlFromLapi();
const CROWDSEC_METRICS_URL = (() => {
	try {
		const url = new URL(configuredMetricsUrl);
		return ["http:", "https:"].includes(url.protocol) ? url : null;
	} catch {
		return null;
	}
})();
const ANUBIS_UPSTREAM = process.env.AUTH_REQUEST_ANUBIS_UPSTREAM || "";
const ANUBIS_TIMEOUT_MS = 3000;
const HONEYPOT_SCENARIO = "anubis-honeypot";

const requireAdmin = (res) => {
	// can() is synchronous in the merged permission model; canAdmin throws
	// for non-admins
	try {
		res.locals.access.canAdmin();
		return true;
	} catch {
		return false;
	}
};

// One shared bucket for both mutating verbs: five attempts per window.
const crsControlLimit = rateLimit({
	windowMs: 5 * 60 * 1000,
	limit: 5,
	standardHeaders: "draft-8",
	legacyHeaders: false,
	skip: (_, res) => !requireAdmin(res),
	handler: (_, res) => res.status(429).send({ error: { message: "crowdsec.crs.control-cooldown" } }),
});

const logsLimit = rateLimit({
	windowMs: 15 * 60 * 1000,
	limit: 30,
	standardHeaders: "draft-8",
	legacyHeaders: false,
	skip: (_, res) => !requireAdmin(res),
	handler: (_, res) => res.status(429).send({ error: { message: "crowdsec.logs.rate-limited" } }),
});

const queryString = (value, maxLength = 256) =>
	typeof value === "string" && value.length <= maxLength ? value.trim() : "";

const queryInteger = (value, fallback, minimum, maximum) => {
	const parsed = typeof value === "string" ? Number.parseInt(value, 10) : Number.NaN;
	return Number.isSafeInteger(parsed) && parsed >= minimum && parsed <= maximum ? parsed : fallback;
};

// The normalizers throw on a LAPI contract mismatch. Answer one stable 502 from
// every reader: Express 5 would otherwise forward the raw throw as a 500
// "Internal Error", which the UI reports as a backend crash rather than an
// upstream contract problem.
const readContract = (normalize, payload, label) => {
	try {
		return normalize(payload);
	} catch (err) {
		debug(logger, `CrowdSec ${label} contract mismatch: ${err}`);
		throw publicError("crowdsec.invalid-response", 502);
	}
};

const topCounts = (counts, limit = INSIGHTS_TOP_N) =>
	Object.entries(counts)
		.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
		.slice(0, limit)
		.map(([name, count]) => ({ name, count }));

const readAlertsSample = async (windowHours, limit) => {
	const params = new URLSearchParams({
		since: `${windowHours}h`,
		limit: String(limit),
		with_decisions: "false",
	});
	try {
		const items = await lapiMachineFetch(`/v1/alerts?${params}`, "GET", true, {
			readJson: (response) => readCrowdsecJson(response, HISTORY_MAX_RESPONSE_BYTES),
		});
		return { items, fallback: false };
	} catch (err) {
		if (err?.message !== "crowdsec.invalid-response" || limit <= INSIGHTS_FALLBACK_ALERT_LIMIT) throw err;
		params.set("limit", String(INSIGHTS_FALLBACK_ALERT_LIMIT));
		const items = await lapiMachineFetch(`/v1/alerts?${params}`, "GET", true, {
			readJson: (response) => readCrowdsecJson(response, INSIGHTS_FALLBACK_MAX_RESPONSE_BYTES),
		});
		return { items, fallback: true };
	}
};

// LAPI's since filter uses StartedAt, so charts and history use that same clock.
const alertTime = (alert) => alert.start_at || alert.created_at || alert.stop_at;

const activityBuckets = (alerts, windowHours, now = Date.now()) => {
	const bucketHours = windowHours <= 24 ? 1 : 24;
	const bucketCount = Math.ceil(windowHours / bucketHours);
	const startMs = now - windowHours * 60 * 60 * 1000;
	const buckets = Array.from({ length: bucketCount }, (_, index) => ({
		start: new Date(startMs + index * bucketHours * 60 * 60 * 1000).toISOString(),
		count: 0,
	}));
	for (const alert of alerts) {
		const timestamp = Date.parse(alertTime(alert));
		if (!Number.isFinite(timestamp) || timestamp > now) continue;
		const index = Math.min(buckets.length - 1, Math.floor((timestamp - startMs) / (bucketHours * 60 * 60 * 1000)));
		if (index >= 0 && index < buckets.length) buckets[index].count += 1;
	}
	return buckets;
};

const attackSpike = (buckets) => {
	if (buckets.length < 2) return false;
	const latest = buckets.at(-1).count;
	const baseline = buckets.slice(0, -1).reduce((sum, bucket) => sum + bucket.count, 0) / (buckets.length - 1);
	return latest >= 5 && latest >= Math.max(2, baseline * 2);
};

export {
	ANUBIS_TIMEOUT_MS,
	ANUBIS_UPSTREAM,
	activityBuckets,
	alertTime,
	attackSpike,
	CAPTCHA_ENABLED,
	COMMUNITY_DECISION_ORIGINS,
	CROWDSEC_METRICS_URL,
	configuredMetricsUrl,
	crsControlLimit,
	HISTORY_MAX_ITEMS,
	HISTORY_MAX_RESPONSE_BYTES,
	HISTORY_PAGE_SIZE_DEFAULT,
	HISTORY_PAGE_SIZE_MAX,
	HISTORY_WINDOW_HOURS_DEFAULT,
	HISTORY_WINDOW_HOURS_MAX,
	HONEYPOT_SCENARIO,
	INSIGHTS_ALERT_LIMIT,
	INSIGHTS_FALLBACK_ALERT_LIMIT,
	INSIGHTS_FALLBACK_MAX_RESPONSE_BYTES,
	INSIGHTS_TOP_N,
	INSIGHTS_WINDOW_HOURS,
	INSIGHTS_WINDOW_OPTIONS,
	LAPI_ALERT_LIMIT,
	LAPI_DECISION_LIMIT,
	LAPI_HONEYPOT_LIMIT,
	LAPI_PAGE_MAX_ITEMS,
	LOCAL_DECISION_ORIGINS,
	METRICS_MAX_RESPONSE_BYTES,
	METRICS_TIMEOUT_MS,
	metricsUrlFromLapi,
	queryInteger,
	queryString,
	readAlertsSample,
	readContract,
	logsLimit,
	requireAdmin,
	SCOPE_PATTERN,
	topCounts,
	withManualBanReasons,
};
