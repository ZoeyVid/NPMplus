// CrowdSec scenario IDs are machine identifiers ("crowdsecurity/http-probing");
// operators think in attack types. One mapping turns every ID into a short
// human label plus a coarse category used to group the attack-mix donut.
// Unknown scenarios fall back to the unprefixed ID, never to a wrong guess.

export interface ScenarioPresentation {
	// exact identifier - still used for filtering and tooltips
	raw: string;
	// short human-readable label
	label: string;
	// one of the category keys below, for donut grouping
	category: string;
}

export const SCENARIO_CATEGORIES = [
	"brute-force",
	"probing",
	"injection",
	"waf",
	"suspicious-client",
	"flooding",
	"manual",
	"honeypot",
	"sync",
	"other",
] as const;

export type ScenarioCategory = (typeof SCENARIO_CATEGORIES)[number];

// acronyms that must not be sentence-cased by the generic humanizer
const ACRONYMS = new Set([
	"bf",
	"cve",
	"http",
	"https",
	"ip",
	"sqli",
	"ssh",
	"rce",
	"lfi",
	"xxe",
	"xss",
	"ua",
	"dns",
	"ftp",
	"smb",
	"tcp",
	"udp",
	"wp",
]);

const communityBlocklistSyncRe = /^update : \+\d+\/-\d+ IPs$/u;

// hoisted so the hot path does not rebuild them per call
const splitTokensRe = /[-_]+/u;
const firstCharRe = /^./u;
const vpatchPrefixRe = /^vpatch-/iu;
const appsecPrefixRe = /^appsec/iu;
const appsecStripRe = /^appsec-?/iu;
const cveProbeRe = /^http-cve-(?<id>\d{4}-\d+)$/iu;
const bruteForceSuffixRe = /^(?<name>.*)-bf$/iu;
const bruteForceWordsRe = /(?<start>^|\s)(?<phrase>bf|brute\s?force)(?<end>\s|$)/iu;
const injectionWordsRe = /sqli|sql|xss|traversal|rce|lfi|xxe|xpath|inject/iu;
const probingWordsRe = /probing|crawl|scan|enum|fpath|glob/iu;
const suspiciousClientWordsRe = /bad-user-agent|http-ua|user-agent/iu;
const floodingWordsRe = /flood|dos\b/iu;

// strip the hub author ("crowdsecurity/", "firewallservices/", ...) from a
// scenario id; plain names and manual/sync strings pass through untouched
const stripAuthor = (id: string) => {
	const slash = id.indexOf("/");
	return slash > 0 ? id.slice(slash + 1) : id;
};

const humanizeToken = (token: string) => (ACRONYMS.has(token) ? token.toUpperCase() : token);

// generic readable form: "http-cve-2021-41773" -> "HTTP cve 2021 41773"
const humanize = (rest: string) =>
	rest
		.split(splitTokensRe)
		.filter(Boolean)
		.map(humanizeToken)
		.join(" ")
		.replace(firstCharRe, (char) => char.toUpperCase());

const present = (raw: string, label: string, category: ScenarioCategory): ScenarioPresentation => ({
	raw,
	label,
	category,
});

const presentScenario = (raw: string): ScenarioPresentation => {
	// blocklist sync bookkeeping keeps its own bucket everywhere
	if (communityBlocklistSyncRe.test(raw)) return present(raw, "Community blocklist sync", "sync");

	if (raw.startsWith("manual/")) return present(raw, "Manual ban", "manual");

	const rest = stripAuthor(raw);

	// the anubis bridge's trap catches get their own bucket, matching the
	// dashboard's dedicated honeypot card
	if (rest === "anubis-honeypot") return present(raw, "Anubis honeypot", "honeypot");

	// vpatch-cve-2024-1234 -> "vPatch CVE-2024-1234"
	if (vpatchPrefixRe.test(rest)) return present(raw, `vPatch ${humanize(rest.slice(7))}`, "waf");
	// appsec rules and engine blocks
	if (appsecPrefixRe.test(rest))
		return present(raw, `WAF rule ${humanize(rest.replace(appsecStripRe, ""))}`.trim(), "waf");
	// exploit probe scenarios name their CVE
	const cve = cveProbeRe.exec(rest);
	if (cve) return present(raw, `Exploit probe CVE-${cve[1]}`, "injection");
	// <service>-bf is the hub's brute force naming convention
	const bf = bruteForceSuffixRe.exec(rest);
	if (bf) return present(raw, `${humanize(bf[1])} brute force`, "brute-force");

	const label = humanize(rest);
	if (bruteForceWordsRe.test(rest)) return present(raw, label, "brute-force");
	// injection patterns win over probing: "http-sqli-probing" is an injection
	if (injectionWordsRe.test(rest)) return present(raw, label, "injection");
	if (probingWordsRe.test(rest)) return present(raw, label, "probing");
	if (suspiciousClientWordsRe.test(rest)) return present(raw, label, "suspicious-client");
	if (floodingWordsRe.test(rest)) return present(raw, label, "flooding");
	return present(raw, label, "other");
};

const cache = new Map<string, ScenarioPresentation>();

export const presentScenarioId = (id: string): ScenarioPresentation => {
	const existing = cache.get(id);
	if (existing) return existing;
	const next = presentScenario(id);
	cache.set(id, next);
	return next;
};

export const scenarioLabel = (id: string) => presentScenarioId(id).label;

export const scenarioCategory = (id: string) => presentScenarioId(id).category;

// keep both ends visible when a name must fit a narrow column:
// "crowdsecurity/http-probing" -> "crowdsecurit…-probing"
export const midTruncate = (value: string, max = 24) => {
	if (value.length <= max) return value;
	const tail = Math.floor((max - 1) / 2);
	const head = max - 1 - tail;
	return `${value.slice(0, head)}…${value.slice(-tail)}`;
};
