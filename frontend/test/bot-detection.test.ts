// biome-ignore lint/correctness/noNodejsModules: this file is executed by Node's test runner.
import assert from "node:assert/strict";
// biome-ignore lint/correctness/noNodejsModules: this file is executed by Node's test runner.
import { readFileSync } from "node:fs";
// biome-ignore lint/correctness/noNodejsModules: this file is executed by Node's test runner.
import it from "node:test";
import { camelizeKeys } from "../src/api/backend/caseConvert.js";
import { botExemptReasons, botFunnel, botPanelState, botRejectedShare } from "../src/pages/Crowdsec/botChallenge.ts";

// The bots tab renders whatever the metrics endpoint already carries; fixtures
// here are seeded with the backend's snake_case wire names and pushed through
// the real camelize transform the API layer applies in transit, so a wire/camel
// field-name drift fails here instead of silently hiding the funnel.
const wireMetrics = (overrides: Record<string, unknown> = {}) =>
	camelizeKeys({ available: true, appsec_metrics_present: true, ...overrides }) as never;

const funnelWire = {
	bot_challenge_metrics_present: true,
	bot_requested: 8,
	bot_submitted: 5,
	bot_accepted: 4,
	bot_rejected: 1,
	bot_submission_rejected: 1,
	bot_exempt: 6,
	bot_exempt_reasons: [{ name: "api", count: 6 }],
};

it("the funnel reads every stage from the wire contract", () => {
	const metrics = wireMetrics(funnelWire);
	assert.deepEqual(botFunnel(metrics), {
		requested: 8,
		submitted: 5,
		accepted: 4,
		rejected: 1,
		exempt: 6,
	});
	assert.deepEqual(botExemptReasons(metrics), [{ name: "api", count: 6 }]);
});

it("panel state distinguishes outage, unwired challenge, idle and active", () => {
	// no metrics at all, and an explicit metrics outage, are both unavailable
	assert.equal(botPanelState(undefined), "metrics-unavailable");
	assert.equal(botPanelState(camelizeKeys({ available: false }) as never), "metrics-unavailable");
	// the challenge family is absent until the runtime serves a stage: that is
	// "not wired / never exercised", and must not read as zero traffic
	assert.equal(botPanelState(wireMetrics()), "challenge-unobserved");
	// family present but no requests yet: observing, not active
	assert.equal(
		botPanelState(wireMetrics({ bot_challenge_metrics_present: true, bot_requested: 0, bot_exempt: 0 })),
		"observing",
	);
	// any served request or exempt decision makes the funnel live
	assert.equal(botPanelState(wireMetrics(funnelWire)), "active");
	assert.equal(
		botPanelState(wireMetrics({ bot_challenge_metrics_present: true, bot_requested: 0, bot_exempt: 2 })),
		"active",
	);
});

it("the rejected share is null until submissions exist, then submission-rejected over submitted", () => {
	// no submissions yet: the share is unknown, not 0, so the panel cannot
	// report a false "0% judged" before the first solved challenge
	assert.equal(botRejectedShare(wireMetrics()), null);
	assert.equal(botRejectedShare(wireMetrics({ bot_submitted: 0, bot_rejected: 0 })), null);
	assert.equal(botRejectedShare(wireMetrics(funnelWire)), 0.2);
	// kind="cookie" rejects (benign incoming-cookie churn) must never lift the
	// submission share: 2 cookie rejects against 2 accepted submissions is 0%
	assert.equal(
		botRejectedShare(
			wireMetrics({ bot_submitted: 2, bot_accepted: 2, bot_rejected: 2, bot_submission_rejected: 0 }),
		),
		0,
	);
	// an older backend without the split field must read as unknown, not the
	// mixed all-kinds number
	assert.equal(botRejectedShare(wireMetrics({ bot_submitted: 2, bot_rejected: 2 })), null);
});

it("the bots tab and its panel strings have English labels", () => {
	// the tab label and panel render these ids directly; a missing key would
	// surface as a raw id in the UI
	const file = new URL("../translations/ui/en.json", import.meta.url);
	const messages = JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
	for (const key of [
		"crowdsec.tabs.bots",
		"crowdsec.bots.title",
		"crowdsec.bots.description",
		"crowdsec.bots.state-metrics-unavailable",
		"crowdsec.bots.state-unobserved",
		"crowdsec.bots.state-observing",
		"crowdsec.bots.state-active",
		"crowdsec.bots.requested",
		"crowdsec.bots.submitted",
		"crowdsec.bots.accepted",
		"crowdsec.bots.rejected",
		"crowdsec.bots.exempt",
		"crowdsec.bots.exempt-reasons",
		"crowdsec.bots.rejected-share",
		"crowdsec.bots.cookies-disabled-hint",
	])
		assert.ok(messages[key], `${key} has no English label`);
});
