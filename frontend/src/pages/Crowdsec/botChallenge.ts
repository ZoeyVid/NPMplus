// Pure view-model for the CrowdSec dashboard "bots" tab (probe #3 surfacing).
// The funnel counters ride the metrics endpoint already polled by the dashboard;
// the wire field names are the summarizeCrowdsecMetrics contract and the funnel
// shape is the eval-VM appsec-bot-challenge trial (probe #3): requested ->
// submitted -> accepted/rejected, with exempt traffic broken down by reason.
import type { CrowdsecMetrics } from "src/api/backend";

export interface BotFunnel {
	requested: number | null;
	submitted: number | null;
	accepted: number | null;
	rejected: number | null;
	exempt: number | null;
}

export type BotPanelState = "metrics-unavailable" | "challenge-unobserved" | "observing" | "active";

export const botFunnel = (metrics?: CrowdsecMetrics): BotFunnel => ({
	requested: metrics?.botRequested ?? null,
	submitted: metrics?.botSubmitted ?? null,
	accepted: metrics?.botAccepted ?? null,
	rejected: metrics?.botRejected ?? null,
	exempt: metrics?.botExempt ?? null,
});

// Presence is metric-driven, never config-driven: the counters only exist once
// the challenge runtime has actually served a stage, so "no samples" means the
// challenge is not wired into this instance (or has never been exercised), not
// that it served zero requests.
export const botPanelState = (metrics?: CrowdsecMetrics): BotPanelState => {
	if (!metrics || metrics.available === false) return "metrics-unavailable";
	if (!metrics.botChallengeMetricsPresent) return "challenge-unobserved";
	const funnel = botFunnel(metrics);
	return (funnel.requested ?? 0) + (funnel.exempt ?? 0) > 0 ? "active" : "observing";
};

// Share of solved-stage submissions that failed validation. This is the number
// an operator watches during the observation window: a rising share means real
// browsers are being judged like bots (Review Focus #1's cookie-blocked case
// surfaces here first, because a cookies-disabled browser re-challenges and
// eventually submits malformed proofs). Null until any submission exists.
// Deliberately uses the submission-stage count, NOT botRejected: that total
// folds in kind="cookie" rejects (replayed/expired incoming cookies), which
// are benign and would fake a rising rejection rate. An older backend without
// the split field yields null ("—") rather than the mixed, misleading number.
export const botRejectedShare = (metrics?: CrowdsecMetrics): number | null => {
	const submitted = metrics?.botSubmitted ?? null;
	const rejected = metrics?.botSubmissionRejected ?? null;
	if (submitted === null || rejected === null || submitted === 0) return null;
	return rejected / submitted;
};

export const botExemptReasons = (metrics?: CrowdsecMetrics): { name: string; count: number }[] =>
	metrics?.botExemptReasons ?? [];
