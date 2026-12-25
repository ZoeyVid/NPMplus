import Alert from "react-bootstrap/Alert";
import type { useCrowdsecMetrics } from "src/hooks";
import { T } from "src/locale";
import { botExemptReasons, botFunnel, botPanelState, botRejectedShare } from "./botChallenge";
import Metric from "./Metric";

// The bots tab surfaces the appsec-bot-challenge funnel (probe #3) from the
// metrics the dashboard already polls; no extra request is made per tab view.
// Counters stay "—" while null because null means the counter does not exist
// yet (challenge not wired or never exercised), which is not the same fact a
// rendered 0 would assert.
const STATE_TONES: Record<string, string> = {
	active: "success",
	observing: "info",
	"challenge-unobserved": "secondary",
	"metrics-unavailable": "secondary",
};

const STATE_IDS: Record<string, string> = {
	active: "crowdsec.bots.state-active",
	observing: "crowdsec.bots.state-observing",
	"challenge-unobserved": "crowdsec.bots.state-unobserved",
	"metrics-unavailable": "crowdsec.bots.state-metrics-unavailable",
};

const share = (value: number | null) => (value === null ? "—" : `${(value * 100).toFixed(1)}%`);

const BotDetection = ({ metrics }: { metrics: ReturnType<typeof useCrowdsecMetrics> }) => {
	const data = metrics.data;
	const state = botPanelState(data);
	const funnel = botFunnel(data);
	const reasons = botExemptReasons(data);
	const rejectedShare = botRejectedShare(data);

	return (
		<>
			<h3>
				<T id="crowdsec.bots.title" />
			</h3>
			<p className="text-secondary">
				<T id="crowdsec.bots.description" />
			</p>
			<Alert variant={STATE_TONES[state]}>
				<T id={STATE_IDS[state]} />
			</Alert>
			<div className="row g-3">
				<Metric label={<T id="crowdsec.bots.requested" />} value={funnel.requested ?? "—"} tone="azure" />
				<Metric label={<T id="crowdsec.bots.submitted" />} value={funnel.submitted ?? "—"} tone="azure" />
				<Metric label={<T id="crowdsec.bots.accepted" />} value={funnel.accepted ?? "—"} tone="green" />
				<Metric label={<T id="crowdsec.bots.rejected" />} value={funnel.rejected ?? "—"} tone="orange" />
				<Metric label={<T id="crowdsec.bots.exempt" />} value={funnel.exempt ?? "—"} tone="secondary" />
				<Metric
					label={<T id="crowdsec.bots.rejected-share" />}
					value={share(rejectedShare)}
					tone={rejectedShare !== null && rejectedShare > 0.5 ? "red" : "secondary"}
				/>
			</div>
			{reasons.length > 0 && (
				<table className="table table-vcenter mt-3">
					<thead>
						<tr>
							<th>
								<T id="crowdsec.bots.exempt-reasons" />
							</th>
							<th className="text-end">Count</th>
						</tr>
					</thead>
					<tbody>
						{reasons.map(({ name, count }) => (
							<tr key={name}>
								<td>{name}</td>
								<td className="text-end">{count}</td>
							</tr>
						))}
					</tbody>
				</table>
			)}
			{/* Review Focus #1: a cookie-blocked browser re-challenges in a loop;
				 the panel always carries the triage pointer so the operator has
				 the documented fix while staring at a rising rejected share. */}
			<Alert variant="secondary" className="mt-3">
				<T id="crowdsec.bots.cookies-disabled-hint" />
			</Alert>
		</>
	);
};

export default BotDetection;
