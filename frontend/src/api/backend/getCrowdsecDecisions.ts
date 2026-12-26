import * as api from "./base";

export interface CrowdsecDecision {
	id: number;
	uuid: string;
	scope: string;
	value: string;
	type: string;
	origin: string;
	scenario: string;
	// the operator's free-text reason on manual bans; LAPI keeps it on the
	// alert message and the backend joins it back onto the decision
	reason?: string;
	duration: string;
	createdAt: string;
	until: string;
	simulated: boolean;
}

export interface CrowdsecDecisionPage {
	items: CrowdsecDecision[];
	limit: number;
	truncated: boolean;
	page: number;
	pageSize: number;
	hasNext: boolean;
	matched: number;
}

export interface CrowdsecDecisionParams {
	page?: number;
	pageSize?: number;
	search?: string;
	origin?: "local" | "community" | "all";
}

export interface CrowdsecEventMeta {
	key: string;
	value: string;
}

export interface CrowdsecEvent {
	timestamp: string;
	meta: CrowdsecEventMeta[];
}

export interface CrowdsecAlert {
	kind?: string;
	id: number;
	message: string;
	scenario: string;
	startAt: string;
	stopAt: string;
	createdAt: string;
	machineId: string;
	simulated: boolean;
	eventsCount: number;
	source: {
		ip: string;
		scope: string;
		value: string;
		country: string;
		asNumber: string;
		asName: string;
		range: string;
		rdns: string;
		latitude: number | null;
		longitude: number | null;
	};
	events: CrowdsecEvent[];
}

export interface CrowdsecUnbanResult {
	nbDeleted: string;
	auditLogged: boolean;
}

export interface CrowdsecBanInput {
	value: string;
	duration: string;
	type: string;
	reason?: string;
}

export interface CrowdsecBanResult {
	created: boolean;
	auditLogged: boolean;
}

export interface CrowdsecInsightsItem {
	name: string;
	count: number;
}

export interface CrowdsecInsights {
	windowHours: number;
	alertCount: number;
	activeDecisions: number | null;
	localActiveDecisions: number | null;
	localActiveDecisionsTruncated?: boolean;
	sampled: boolean;
	activity: { start: string; count: number }[];
	home: { latitude: number; longitude: number } | null;
	locations: { latitude: number; longitude: number; country: string; count: number }[];
	signals: { id: string; severity: "info" | "warning"; type: "active-bans" | "attack-spike"; count?: number }[];
	topScenarios: CrowdsecInsightsItem[];
	topCountries: CrowdsecInsightsItem[];
	topAsns: CrowdsecInsightsItem[];
	topIps: CrowdsecInsightsItem[];
	topTargets: CrowdsecInsightsItem[];
}

export interface CrowdsecHistoryParams {
	cursor?: string;
	page: number;
	pageSize: number;
	windowHours: number;
	search?: string;
	scenario?: string;
	country?: string;
	target?: string;
}

export interface CrowdsecAlertContext {
	items: CrowdsecAlert[];
	limit: number;
	truncated: boolean;
}

export interface CrowdsecAlertPage {
	scanMode?: boolean;
	nextCursor?: string | null;
	scanned?: number;
	start?: string;
	end?: string;
	items: CrowdsecAlert[];
	page: number;
	pageSize: number;
	hasNext: boolean;
	matched: number;
	windowHours: number;
	truncated: boolean;
}

export interface CrowdsecMetrics {
	available: boolean;
	error?: string;
	appsecConfigured?: boolean | null;
	crsInstallerMode?: "observe" | null;
	crsObservationHits?: number;
	crsInbandHits?: number;
	crsRules?: { name: string; count: number }[];
	appsecFailureAction?: "deny" | "passthrough" | null;
	appsecDropUnreadableBody?: boolean | null;
	appsecMetricsPresent?: boolean;
	activeDecisions?: number | null;
	localActiveDecisions?: number | null;
	communityActiveDecisions?: number | null;
	decisionOrigins?: { name: string; count: number }[];
	alerts?: number | null;
	appsecRequests?: number | null;
	appsecBlocked?: number | null;
	appsecPassed?: number | null;
	appsecBlockRate?: number | null;
	appsecRules?: { name: string; count: number }[];
	bouncerRequests?: number | null;
	bouncerDecisionHits?: number | null;
	machineRequests?: number | null;
	parserHits?: number | null;
	parserMetricScope?: "events" | "nodes";
	parserSuccessRate?: number | null;
	whitelistHits?: number | null;
	averageLapiMs?: number | null;
	averageParsingMs?: number | null;
	// Bot challenge funnel (appsec-bot-challenge collection, probe #3). The
	// family is absent until the challenge runtime has served a stage, so
	// null means "not wired / never exercised", never zero traffic.
	botChallengeMetricsPresent?: boolean;
	botRequested?: number | null;
	botSubmitted?: number | null;
	botAccepted?: number | null;
	botRejected?: number | null;
	/** Rejected at the submission stage only (kind=submission/protocol); excludes benign incoming-cookie rejects. */
	botSubmissionRejected?: number | null;
	botExempt?: number | null;
	botExemptReasons?: { name: string; count: number }[];
}

export interface CrowdsecCrsControl {
	available: boolean;
	eligible: boolean;
	enabled: boolean;
	/** Backend-derived single truth: never renders operation `state` as configuration. */
	effective: "unavailable" | "unmanaged" | "disabled" | "enabled";
	state: "idle" | "running" | "enabled" | "failed" | "rollback-failed" | "unavailable";
	retryAfter?: number;
}

export async function getCrowdsecCrsControl(signal?: AbortSignal): Promise<CrowdsecCrsControl> {
	return await api.get({ url: "/crowdsec/crs" }, signal);
}

export async function enableCrowdsecCrs(): Promise<{ accepted: true; state: "running" | "enabled" }> {
	return await api.post({ url: "/crowdsec/crs", data: { mode: "observe" } });
}

export async function disableCrowdsecCrs(): Promise<{ accepted: true; state: "running" | "idle" }> {
	return await api.del({ url: "/crowdsec/crs" });
}

export async function createCrowdsecBan(data: CrowdsecBanInput): Promise<CrowdsecBanResult> {
	return await api.post({ url: "/crowdsec/decisions", data });
}

export async function getCrowdsecInsights(windowHours = 24, signal?: AbortSignal): Promise<CrowdsecInsights> {
	return await api.get({ url: "/crowdsec/insights", params: { windowHours } }, signal);
}

export async function getCrowdsecAlertHistory(
	params: CrowdsecHistoryParams,
	signal?: AbortSignal,
): Promise<CrowdsecAlertPage> {
	return await api.get({ url: "/crowdsec/history/alerts", params: { ...params } }, signal);
}

export async function getCrowdsecMetrics(signal?: AbortSignal): Promise<CrowdsecMetrics> {
	return await api.get({ url: "/crowdsec/metrics" }, signal);
}

export async function getCrowdsecDecisions(
	params: CrowdsecDecisionParams = {},
	signal?: AbortSignal,
): Promise<CrowdsecDecisionPage> {
	return await api.get(
		{
			url: "/crowdsec/decisions",
			params: { page: params.page, pageSize: params.pageSize, search: params.search, origin: params.origin },
		},
		signal,
	);
}

export async function getCrowdsecAlerts(
	scope: string,
	value: string,
	signal?: AbortSignal,
): Promise<CrowdsecAlertContext> {
	return await api.get({ url: "/crowdsec/alerts", params: { scope, value } }, signal);
}

export async function unbanCrowdsecDecision(id: number): Promise<CrowdsecUnbanResult> {
	return await api.post({ url: "/crowdsec/decisions/delete", data: { id } });
}

export interface CrowdsecCaptchaStatus {
	available: boolean;
}

export async function getCrowdsecCaptchaStatus(signal?: AbortSignal): Promise<CrowdsecCaptchaStatus> {
	return await api.get({ url: "/crowdsec/captcha-status" }, signal);
}
