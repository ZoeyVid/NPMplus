import {
	IconChevronDown,
	IconChevronLeft,
	IconChevronRight,
	IconRefresh,
	IconSearch,
	IconTrash,
} from "@tabler/icons-react";
import { Fragment, useDeferredValue, useState } from "react";
import Alert from "react-bootstrap/Alert";
import type { CrowdsecAlert, CrowdsecDecision } from "src/api/backend";
import { Button } from "src/components";
import { useCrowdsecAlerts, useCrowdsecDecisions, useUnbanCrowdsecDecision } from "src/hooks";
import { formatDateTime, intl, T } from "src/locale";
import { showDeleteConfirmModal, showManualBanModal } from "src/modals";
import { showError, showSuccess } from "src/notifications";
import styles from "./ActiveBans.module.css";
import AttackDetails, { AlertSource } from "./AttackDetails";
import { TableSkeleton } from "./LoadingSkeleton";
import { decisionTarget } from "./utils";

const AlertContext = ({ decision }: { decision: CrowdsecDecision }) => {
	const query = useCrowdsecAlerts(decision.id, decision.scope, decision.value, true);
	if (query.isFetching && !query.data) return <div className="text-secondary small py-2">…</div>;
	if (query.isError && !query.data)
		return (
			<div className="text-secondary small py-2">
				<T id={query.error?.message || "error.unknown"} />
			</div>
		);
	const alerts = query.data?.items ?? [];
	if (!alerts.length)
		return (
			<div className="text-secondary small py-2">
				<T id="crowdsec.no-alerts" />
			</div>
		);
	return (
		<div className="py-2">
			{/* one ban fans out into several alerts - a rule match each, plus the
			    aggregate crowdsec raises over them - and every one of them names
			    the same address. State the source and the evidence caveat once
			    here instead of repeating both under each alert. */}
			<div className="small">
				<dl className="mb-2">
					<dt>
						<T id="crowdsec.source" />
					</dt>
					<dd>
						<AlertSource source={alerts[0].source} />
					</dd>
				</dl>
				<p className="text-secondary">
					<T id="crowdsec.evidence.detected" />
				</p>
			</div>
			{query.data?.truncated && (
				<Alert variant="info" className="small">
					<T id="crowdsec.truncated-alerts" data={{ limit: query.data.limit }} />
				</Alert>
			)}
			{alerts.map((alert: CrowdsecAlert) => (
				<AttackDetails key={alert.id} alert={alert} compact />
			))}
		</div>
	);
};

const ActiveBans = () => {
	const [page, setPage] = useState(1);
	const [search, setSearch] = useState("");
	const [expanded, setExpanded] = useState<number | null>(null);
	const deferredSearch = useDeferredValue(search.trim());
	const query = useCrowdsecDecisions(
		{ page, pageSize: 25, search: deferredSearch, origin: "local" },
		{ placeholderData: (previous: unknown) => previous },
	);
	const unban = useUnbanCrowdsecDecision();

	const confirmUnban = (decision: CrowdsecDecision) =>
		showDeleteConfirmModal({
			title: <T id="crowdsec.unban-title" data={{ target: decisionTarget(decision) }} />,
			children: <T id="crowdsec.unban-content" data={{ id: decision.id }} />,
			subject: decisionTarget(decision),
			details: (
				<T
					id="crowdsec.unban-details"
					data={{ origin: decision.origin, scenario: decision.scenario, type: decision.type }}
				/>
			),
			confirmLabel: <T id="crowdsec.unban" />,
			onConfirm: async () => {
				const result = await unban.mutateAsync(decision.id);
				showSuccess(intl.formatMessage({ id: "crowdsec.unban-created" }, { target: decisionTarget(decision) }));
				if (!result.auditLogged) showError(intl.formatMessage({ id: "crowdsec.audit-warning" }));
			},
		});

	return (
		<div id="crowdsec-active-bans">
			<div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
				<div>
					<h3 className="mb-1">
						<T id="crowdsec.tabs.bans" />
					</h3>
					<div className="text-secondary small">
						<T id="crowdsec.local-only-help" />
					</div>
				</div>
				<div className="d-flex flex-wrap gap-2">
					<div className="input-group input-group-flat w-auto">
						<span className="input-group-text">
							<IconSearch size={16} />
						</span>
						<input
							className="form-control form-control-sm"
							type="search"
							aria-label={intl.formatMessage({ id: "crowdsec.search" })}
							value={search}
							placeholder={intl.formatMessage({ id: "crowdsec.search" })}
							onChange={(event) => {
								setSearch(event.target.value);
								setPage(1);
							}}
						/>
					</div>
					<Button actionType="danger" onClick={() => showManualBanModal({})}>
						<T id="crowdsec.ban" />
					</Button>
					<Button
						actionType="secondary"
						variant="outline"
						isLoading={query.isLoading}
						onClick={() => query.refetch()}
					>
						<IconRefresh size={16} />
						<span className="visually-hidden">
							<T id="crowdsec.refresh" />
						</span>
					</Button>
				</div>
			</div>
			{query.isError && !query.data ? (
				<Alert variant="danger">
					<T id={query.error?.message || "error.unknown"} />
				</Alert>
			) : !query.data ? (
				<TableSkeleton />
			) : (
				<>
					{query.isError && (
						<Alert variant="warning">
							<T id="crowdsec.stale" /> <T id={query.error?.message || "error.unknown"} />
						</Alert>
					)}
					{query.data.truncated && (
						<Alert variant="info">
							<T id="crowdsec.truncated-bans" data={{ limit: query.data.limit }} />
						</Alert>
					)}
					<div className="table-responsive">
						<table className={`table table-vcenter table-striped ${styles.table}`}>
							<thead>
								<tr>
									<th aria-label={intl.formatMessage({ id: "crowdsec.details" })} />
									<th>
										<T id="crowdsec.target" />
									</th>
									<th>
										<T id="crowdsec.reason" />
									</th>
									<th>
										<T id="crowdsec.origin" />
									</th>
									<th>
										<T id="crowdsec.action" />
									</th>
									<th>
										<T id="crowdsec.expires" />
									</th>
									<th />
								</tr>
							</thead>
							<tbody>
								{query.data.items.length === 0 && (
									<tr>
										<td colSpan={7} className="text-center text-secondary py-5">
											<T id={deferredSearch ? "crowdsec.no-matches" : "crowdsec.empty-local"} />
										</td>
									</tr>
								)}
								{query.data.items.map((decision) => {
									const open = expanded === decision.id;
									return (
										<Fragment key={decision.id}>
											<tr>
												<td className="w-1">
													<button
														type="button"
														className="btn btn-sm btn-ghost-secondary"
														aria-expanded={open}
														aria-label={intl.formatMessage({
															id: open
																? "crowdsec.collapse-details"
																: "crowdsec.expand-details",
														})}
														onClick={() => setExpanded(open ? null : decision.id)}
													>
														{/* no rotate utility class in tabler 1.4.0: rotate the collapsed chevron inline */}
														<IconChevronDown
															size={16}
															style={open ? undefined : { transform: "rotate(-90deg)" }}
														/>
													</button>
												</td>
												<td
													className="text-break"
													data-label={intl.formatMessage({ id: "crowdsec.target" })}
												>
													{decisionTarget(decision)}
												</td>
												<td
													className="text-break"
													data-label={intl.formatMessage({ id: "crowdsec.reason" })}
												>
													{/* manual bans carry the operator's free-text reason (joined from
													    the alert); automatic bans fall back to the classifier tag */}
													{decision.reason ?? decision.scenario}
													{decision.simulated && (
														<span
															className="badge bg-yellow-lt ms-1"
															title={intl.formatMessage({
																id: "crowdsec.simulated-help",
															})}
														>
															<T id="crowdsec.simulated" />
														</span>
													)}
												</td>
												<td data-label={intl.formatMessage({ id: "crowdsec.origin" })}>
													{decision.origin}
												</td>
												<td data-label={intl.formatMessage({ id: "crowdsec.action" })}>
													{decision.type}
												</td>
												<td
													data-label={intl.formatMessage({ id: "crowdsec.expires" })}
													title={
														decision.duration
															? intl.formatMessage(
																	{ id: "crowdsec.expires-in" },
																	{ duration: decision.duration },
																)
															: undefined
													}
												>
													{decision.until ? (
														formatDateTime(decision.until)
													) : decision.duration ? (
														<T
															id="crowdsec.expires-in"
															data={{ duration: decision.duration }}
														/>
													) : (
														<T id="crowdsec.unknown-duration" />
													)}
												</td>
												<td className="text-end">
													<Button
														size="sm"
														actionType="danger"
														onClick={() => confirmUnban(decision)}
													>
														<IconTrash size={16} />
														<T id="crowdsec.unban" />
													</Button>
												</td>
											</tr>
											{open && (
												<tr>
													<td colSpan={7} className="bg-secondary-lt">
														<AlertContext decision={decision} />
													</td>
												</tr>
											)}
										</Fragment>
									);
								})}
							</tbody>
						</table>
					</div>
					<div className="d-flex flex-wrap gap-2 align-items-center justify-content-between pt-3 border-top">
						<span className="text-secondary">
							<T id="crowdsec.history.page" data={{ page }} />
							{deferredSearch && (
								<>
									·
									<T
										id={query.data.truncated ? "crowdsec.matches-at-least" : "crowdsec.matches"}
										data={{ count: query.data.matched }}
									/>
								</>
							)}
						</span>
						<div className="btn-list">
							<Button
								actionType="secondary"
								variant="outline"
								disabled={page === 1 || query.isLoading}
								onClick={() => setPage((value) => Math.max(1, value - 1))}
							>
								<IconChevronLeft size={16} />
								<T id="crowdsec.previous" />
							</Button>
							<Button
								actionType="secondary"
								variant="outline"
								disabled={!query.data.hasNext || query.isLoading}
								onClick={() => setPage((value) => value + 1)}
							>
								<T id="crowdsec.next" />
								<IconChevronRight size={16} />
							</Button>
						</div>
					</div>
				</>
			)}
		</div>
	);
};

export default ActiveBans;
