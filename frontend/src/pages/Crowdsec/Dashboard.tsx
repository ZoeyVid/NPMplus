import {
	IconActivity,
	IconBell,
	IconBellOff,
	IconBug,
	IconChevronRight,
	IconRefresh,
	IconShield,
	IconShieldCheck,
	IconWorld,
} from "@tabler/icons-react";
import { useQueryClient } from "@tanstack/react-query";
import { lazy, type KeyboardEvent as ReactKeyboardEvent, Suspense, useEffect, useState } from "react";
import Alert from "react-bootstrap/Alert";
import type { CrowdsecInsightsItem } from "src/api/backend";
import { Button } from "src/components";
import { useAnubisStatus, useCrowdsecInsights, useCrowdsecMetrics } from "src/hooks";
import { formatDateTime, intl, T } from "src/locale";
import ActiveBans from "./ActiveBans";
import ActivityStrip from "./ActivityStrip";
import AnimatedLogo from "./AnimatedLogo";
import AppsecSummary from "./AppsecSummary";
import Attackers from "./Attackers";
import AttackHistory from "./AttackHistory";
import AttackMix from "./AttackMix";
import BotDetection from "./BotDetection";
import styles from "./Dashboard.module.css";
import EnforcementTelemetry from "./EnforcementTelemetry";
import HostControls from "./HostControls";
import KpiDetailsModal from "./KpiDetailsModal";
import { OverviewSkeleton, TableSkeleton } from "./LoadingSkeleton";
import Metric from "./Metric";
import SystemMetrics from "./SystemMetrics";
import type { DashboardTab, KpiKind } from "./shared";
import {
	anubisServiceStatus,
	appsecStatus,
	boundedCount,
	clampWindowHours,
	honeypotStatus,
	notificationPlan,
	WINDOW_HOURS_DEFAULT,
	WINDOW_OPTIONS,
} from "./shared";
import WafMonitoring from "./WafMonitoring";

const AttackMap = lazy(() => import("./AttackMap"));

const NOTIFICATIONS_KEY = "npmplus.crowdsec.browser-notifications";
const LAST_SIGNAL_KEY = "npmplus.crowdsec.last-signal";
type BrowserNotificationState = NotificationPermission | "unsupported";

const QuickFilters = ({ items, onSelect }: { items: CrowdsecInsightsItem[]; onSelect: (value: string) => void }) =>
	items.length === 0 ? (
		<span className="text-secondary small">
			<T id="crowdsec.insights.empty" />
		</span>
	) : (
		<div className="d-flex flex-wrap gap-1">
			{items.map((item) => (
				<button
					type="button"
					key={item.name}
					className={`btn btn-sm btn-outline-secondary ${styles.quickFilter}`}
					onClick={() => onSelect(item.name)}
				>
					{item.name} <span className="badge bg-secondary-lt ms-1">{item.count}</span>
				</button>
			))}
		</div>
	);

const CrowdsecDashboard = () => {
	const queryClient = useQueryClient();
	const [tab, setTab] = useState<DashboardTab>("overview");
	const [kpi, setKpi] = useState<KpiKind | null>(null);
	const [windowHours, setWindowHours] = useState(WINDOW_HOURS_DEFAULT);
	const [page, setPage] = useState(1);
	const [attackerRefresh, setAttackerRefresh] = useState(0);
	const [search, setSearch] = useState("");
	const [scenario, setScenario] = useState("");
	const [country, setCountry] = useState("");
	const [target, setTarget] = useState("");
	const [notificationsEnabled, setNotificationsEnabled] = useState(
		() =>
			typeof Notification !== "undefined" &&
			Notification.permission === "granted" &&
			localStorage.getItem(NOTIFICATIONS_KEY) === "true",
	);
	const [notificationPermission, setNotificationPermission] = useState<BrowserNotificationState>(() =>
		typeof Notification === "undefined" ? "unsupported" : Notification.permission,
	);
	const [showNotificationHelp, setShowNotificationHelp] = useState(false);
	const insights = useCrowdsecInsights(windowHours);
	const metrics = useCrowdsecMetrics();
	const anubis = useAnubisStatus();

	useEffect(() => {
		if (!notificationsEnabled || typeof Notification === "undefined" || Notification.permission !== "granted")
			return;
		const { announce, forget } = notificationPlan(
			insights.data?.signals,
			insights.isError,
			(type) => localStorage.getItem(`${LAST_SIGNAL_KEY}.${type}`) !== null,
		);
		for (const type of forget) localStorage.removeItem(`${LAST_SIGNAL_KEY}.${type}`);
		if (!announce) return;
		const count = insights.data?.signals.find((item) => item.type === announce)?.count ?? 0;
		const body =
			announce === "lapi"
				? intl.formatMessage({ id: "crowdsec.notification.unavailable" })
				: announce === "attack-spike"
					? intl.formatMessage({ id: "crowdsec.notification.spike" })
					: intl.formatMessage({ id: "crowdsec.notification.bans" }, { count });
		const notice = new Notification(intl.formatMessage({ id: "crowdsec.title" }), { body, tag: announce });
		notice.onclick = () => notice.close();
		localStorage.setItem(`${LAST_SIGNAL_KEY}.${announce}`, "true");
	}, [notificationsEnabled, insights.data?.signals, insights.isError]);

	const toggleNotifications = async () => {
		if (notificationsEnabled) {
			localStorage.setItem(NOTIFICATIONS_KEY, "false");
			setNotificationsEnabled(false);
			setShowNotificationHelp(false);
			return;
		}
		if (typeof Notification === "undefined") return;
		const permission =
			Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
		setNotificationPermission(permission);
		if (permission === "granted") {
			localStorage.setItem(NOTIFICATIONS_KEY, "true");
			setNotificationsEnabled(true);
			setShowNotificationHelp(false);
			return;
		}
		localStorage.setItem(NOTIFICATIONS_KEY, "false");
		setShowNotificationHelp(true);
	};
	const quickFilter = (setter: (value: string) => void, value: string) => {
		setter(value);
		setPage(1);
		setTab("activity");
	};
	// the toolbar refresh must also cover the activity and bans tables, whose
	// queries live in the tab components rather than this page
	const refresh = async () => {
		setAttackerRefresh((value) => value + 1);
		await Promise.all([insights.refetch(), metrics.refetch(), anubis.refetch()]);
		await queryClient.invalidateQueries({ queryKey: ["crowdsec-decisions"] });
		await queryClient.invalidateQueries({ queryKey: ["crowdsec-alert-history"] });
		await queryClient.invalidateQueries({ queryKey: ["security-telemetry"] });
	};
	const tabs: { id: DashboardTab; label: string }[] = [
		{ id: "overview", label: "crowdsec.tabs.overview" },
		{ id: "attackers", label: "crowdsec.attackers.title" },
		{ id: "activity", label: "crowdsec.tabs.activity" },
		{ id: "bans", label: "crowdsec.tabs.bans" },
		{ id: "waf", label: "crowdsec.tabs.waf" },
		{ id: "bots", label: "crowdsec.tabs.bots" },
		{ id: "hosts", label: "crowdsec.tabs.hosts" },
		{ id: "system", label: "crowdsec.tabs.system" },
	];
	const serviceStatus =
		anubis.isError && !anubis.data
			? { label: "crowdsec.anubis.container-down", tone: "red" as const }
			: anubis.isRefetchError
				? { label: "crowdsec.status.stale", tone: "orange" as const }
				: anubisServiceStatus(anubis.data);
	const trapStatus =
		anubis.isError && !anubis.data
			? { label: "crowdsec.anubis.honeypot-unavailable", tone: "red" as const }
			: anubis.isRefetchError
				? { label: "crowdsec.status.stale", tone: "orange" as const }
				: honeypotStatus(anubis.data);
	const crowdsecStatus =
		insights.isError && !insights.data
			? { label: "crowdsec.status.down", tone: "red" }
			: insights.isRefetchError
				? { label: "crowdsec.status.stale", tone: "orange" }
				: !insights.data
					? { label: "crowdsec.status.checking", tone: "orange" }
					: { label: "crowdsec.status.up", tone: "green" };
	const wafStatus =
		metrics.isError && !metrics.data
			? { label: "crowdsec.appsec.status-monitoring-unavailable", tone: "orange" as const }
			: appsecStatus(metrics.data, metrics.isRefetchError);
	const notificationLabel =
		notificationPermission === "unsupported"
			? "crowdsec.notifications.unsupported"
			: notificationPermission === "denied"
				? "crowdsec.notifications.blocked"
				: notificationsEnabled
					? "crowdsec.notifications.on"
					: "crowdsec.notifications.off";
	const partialRefreshFailed = insights.isRefetchError || metrics.isRefetchError || anubis.isRefetchError;
	const secondarySourceUnavailable = (metrics.isError && !metrics.data) || (anubis.isError && !anubis.data);
	const metricsDegraded = metrics.data && metrics.data.available === false;
	const lastUpdatedAt = Math.min(
		insights.data ? insights.dataUpdatedAt : Number.POSITIVE_INFINITY,
		metrics.data ? metrics.dataUpdatedAt : Number.POSITIVE_INFINITY,
		anubis.data ? anubis.dataUpdatedAt : Number.POSITIVE_INFINITY,
	);
	const moveTabFocus = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
		let nextIndex: number | undefined;
		if (event.key === "ArrowRight") nextIndex = (index + 1) % tabs.length;
		if (event.key === "ArrowLeft") nextIndex = (index - 1 + tabs.length) % tabs.length;
		if (event.key === "Home") nextIndex = 0;
		if (event.key === "End") nextIndex = tabs.length - 1;
		if (nextIndex === undefined) return;
		event.preventDefault();
		setTab(tabs[nextIndex].id);
		// biome-ignore lint/style/useDomQuerySelector: focus management after keyboard tab navigation; target is the tab button rendered with this id
		document.getElementById(`crowdsec-tab-${tabs[nextIndex].id}`)?.focus();
	};

	return (
		<>
			<div className={`${styles.dashboard} card mt-4 overflow-visible`}>
				<div className={`${styles.toolbar} sticky-top bg-body border-bottom`}>
					<div className="card-header border-0">
						<div className="row w-100 align-items-center g-2">
							<div className="col-12 col-md">
								<h2 className={`${styles.pageTitle} card-title d-flex align-items-center gap-2`}>
									<AnimatedLogo size="compact" />
									<T id="crowdsec.dashboard" />
								</h2>
								<p className={`${styles.pageDescription} text-secondary`}>
									<T id="crowdsec.overview.description" />
								</p>
								<div className={`${styles.updatedAt} text-secondary small`}>
									{Number.isFinite(lastUpdatedAt) && lastUpdatedAt > 0 && (
										<span className="text-secondary small">
											<T
												id="crowdsec.last-updated"
												data={{
													date: formatDateTime(new Date(lastUpdatedAt).toISOString()),
												}}
											/>
										</span>
									)}
								</div>
							</div>
							<div className={`${styles.controls} col-12 col-md-auto d-flex gap-2`}>
								<select
									className="form-select form-select-sm w-auto"
									aria-label={intl.formatMessage({ id: "crowdsec.window" })}
									value={windowHours}
									onChange={(event) => {
										setWindowHours(clampWindowHours(event.target.value));
										setPage(1);
									}}
								>
									{WINDOW_OPTIONS.map((hours) => (
										<option key={hours} value={hours}>
											{hours >= 168 ? `${hours / 24}d` : `${hours}h`}
										</option>
									))}
								</select>
								<Button
									actionType="secondary"
									variant="outline"
									disabled={notificationPermission === "unsupported"}
									aria-pressed={notificationsEnabled}
									aria-label={intl.formatMessage({ id: notificationLabel })}
									onClick={toggleNotifications}
								>
									{notificationsEnabled ? <IconBell size={16} /> : <IconBellOff size={16} />}
									<span className={`${styles.notificationText} ms-1`}>
										<T id={notificationLabel} />
									</span>
								</Button>
								{/* the polls refetch every 10-60s; a background refetch must not
								    disable the refresh button or swallow the click */}
								<Button
									actionType="secondary"
									variant="outline"
									isLoading={insights.isLoading || metrics.isLoading || anubis.isLoading}
									aria-label={intl.formatMessage({ id: "crowdsec.refresh" })}
									onClick={refresh}
								>
									<IconRefresh size={16} />
									<span className="visually-hidden">
										<T id="crowdsec.refresh" />
									</span>
								</Button>
							</div>
						</div>
					</div>
					<section
						className={styles.serviceGrid}
						aria-label={intl.formatMessage({ id: "crowdsec.overview.services" })}
					>
						{[
							{
								name: "CrowdSec",
								icon: IconShield,
								status: crowdsecStatus,
								action: () => setTab("system"),
							},
							{
								name: intl.formatMessage({ id: "crowdsec.overview.waf" }),
								icon: IconShieldCheck,
								status: wafStatus,
								action: () => setTab("waf"),
							},
							{ name: "Anubis", icon: IconShield, status: serviceStatus, action: () => setKpi("anubis") },
							{
								name: intl.formatMessage({ id: "crowdsec.overview.honeypot" }),
								icon: IconBug,
								status: trapStatus,
								action: () => setKpi("anubis"),
							},
						].map(({ name, icon: Icon, status, action }) => (
							<button key={name} type="button" className={styles.serviceItem} onClick={action}>
								<Icon size={20} className="text-secondary" aria-hidden="true" />
								<span className={styles.serviceText}>
									<span className={styles.serviceName}>{name}</span>
									<span className={styles.serviceStatus}>
										<span className={`bg-${status.tone} ${styles.statusDot}`} aria-hidden="true" />
										<T id={status.label} />
									</span>
								</span>
								<IconChevronRight size={16} className="text-secondary" aria-hidden="true" />
							</button>
						))}
					</section>
					<div className={`${styles.tabScroller} px-3`}>
						<div
							className={`${styles.tabs} nav nav-tabs card-header-tabs`}
							role="tablist"
							aria-label={intl.formatMessage({ id: "crowdsec.tabs.label" })}
						>
							{tabs.map((item, index) => (
								<div className="nav-item" key={item.id}>
									<button
										id={`crowdsec-tab-${item.id}`}
										type="button"
										role="tab"
										aria-selected={tab === item.id}
										aria-controls="crowdsec-tab-panel"
										tabIndex={tab === item.id ? 0 : -1}
										className={`nav-link ${tab === item.id ? "active" : ""}`}
										onClick={() => setTab(item.id)}
										onKeyDown={(event) => moveTabFocus(event, index)}
									>
										<T id={item.label} />
									</button>
								</div>
							))}
						</div>
					</div>
				</div>
				<div
					id="crowdsec-tab-panel"
					className="card-body"
					role="tabpanel"
					aria-labelledby={`crowdsec-tab-${tab}`}
				>
					{showNotificationHelp && notificationPermission === "denied" && (
						<Alert variant="warning" dismissible onClose={() => setShowNotificationHelp(false)}>
							<T id="crowdsec.notifications.blocked-help" />
						</Alert>
					)}
					{partialRefreshFailed && (
						<Alert variant="warning">
							<T id="crowdsec.partial-refresh" />
						</Alert>
					)}
					{secondarySourceUnavailable && (
						<Alert variant="warning">
							<T id="crowdsec.partial-unavailable" />
						</Alert>
					)}
					{metricsDegraded && (
						<Alert variant="warning">
							<T id={metrics.data?.error || "crowdsec.metrics-unavailable"} />
						</Alert>
					)}
					{insights.isError && !insights.data && (
						<Alert variant="danger">
							<T id="crowdsec.insights.error" />: <T id={insights.error?.message || "error.unknown"} />
						</Alert>
					)}
					{tab === "overview" &&
						(!insights.data ? (
							insights.isError ? null : (
								<OverviewSkeleton />
							)
						) : (
							<>
								{insights.data.signals.some((signal) => signal.type === "attack-spike") && (
									<Alert variant="warning">
										<T id="crowdsec.spike-warning" />
									</Alert>
								)}
								{insights.data.sampled && (
									<Alert variant="info">
										<T id="crowdsec.insights.sampled" />
									</Alert>
								)}
								<div className={styles.sectionHeader}>
									<h3>
										<T id="crowdsec.overview.snapshot" />
									</h3>
									<span className="text-secondary small">
										<T id="crowdsec.overview.snapshot-hint" />
									</span>
								</div>
								<div className={`${styles.snapshotGrid} row g-3 mb-4`}>
									<Metric
										label={<T id="crowdsec.kpi.attacks" />}
										icon={<IconActivity size={20} />}
										scope={<T id="crowdsec.overview.window" data={{ hours: windowHours }} />}
										value={
											insights.data.sampled
												? `${insights.data.alertCount}+`
												: insights.data.alertCount
										}
										description={<T id="crowdsec.kpi.attacks-hint" data={{ hours: windowHours }} />}
										onClick={() => setKpi("attacks")}
									/>
									<Metric
										label={<T id="crowdsec.kpi.local" />}
										icon={<IconShieldCheck size={20} />}
										scope={<T id="crowdsec.overview.active-now" />}
										value={boundedCount(
											insights.data.localActiveDecisions,
											insights.data.localActiveDecisionsTruncated,
										)}
										tone="azure"
										description={<T id="crowdsec.kpi.local-hint" />}
										onClick={() => setKpi("local")}
									/>
									<Metric
										label={<T id="crowdsec.kpi.community" />}
										icon={<IconWorld size={20} />}
										scope={<T id="crowdsec.overview.active-now" />}
										value={metrics.data?.communityActiveDecisions ?? "—"}
										tone="green"
										description={
											<T
												id={
													typeof metrics.data?.communityActiveDecisions === "number"
														? "crowdsec.kpi.community-hint"
														: metrics.data
															? "crowdsec.kpi.community-metrics-degraded"
															: "crowdsec.kpi.community-metrics-loading"
												}
											/>
										}
										onClick={() => setKpi("community")}
									/>
									<Metric
										label={<T id="crowdsec.kpi.honeypot" />}
										icon={<IconBug size={20} />}
										scope={<T id="crowdsec.overview.active-now" />}
										value={boundedCount(
											anubis.data?.honeypot.activeCount,
											anubis.data?.honeypot.truncated,
										)}
										tone={trapStatus.tone}
										description={<T id={trapStatus.label} />}
										onClick={() => setKpi("anubis")}
									/>
								</div>
								<div className={styles.wafOverview}>
									<AppsecSummary metrics={metrics} onOpen={() => setTab("waf")} />
								</div>
								<div className={styles.overviewGrid}>
									<section className={styles.overviewPanel} aria-labelledby="attack-mix-heading">
										<div className={styles.sectionHeader}>
											<h3 id="attack-mix-heading">
												<T id="crowdsec.overview.detections" />
											</h3>
											<button
												type="button"
												className={styles.sectionLink}
												onClick={() => setTab("activity")}
											>
												<T id="crowdsec.overview.view-activity" />
												<IconChevronRight size={16} aria-hidden="true" />
											</button>
										</div>
										<p className="text-secondary small">
											<T id="crowdsec.overview.detections-hint" data={{ hours: windowHours }} />
										</p>
										<AttackMix
											items={insights.data.topScenarios}
											total={insights.data.alertCount}
											sampled={insights.data.sampled}
											windowHours={windowHours}
											onSelect={() => setKpi("attacks")}
										/>
										<ActivityStrip activity={insights.data.activity} windowHours={windowHours} />
									</section>
									<section className={styles.overviewPanel} aria-labelledby="attack-map-heading">
										<div className={styles.sectionHeader}>
											<h3 id="attack-map-heading">
												<T id="crowdsec.attack-map" />
											</h3>
										</div>
										<p className="text-secondary small">
											<T id="crowdsec.overview.origins-hint" />
										</p>
										{insights.data.locations.length ? (
											<Suspense fallback={<TableSkeleton />}>
												<AttackMap items={insights.data.locations} home={insights.data.home} />
											</Suspense>
										) : (
											<div className="text-secondary py-5 text-center">
												<T id="crowdsec.location-empty" />
											</div>
										)}
									</section>
								</div>
								<details className={styles.exploreDetails}>
									<summary>
										<T id="crowdsec.overview.explore" />
										<span className="text-secondary small">
											<T id="crowdsec.overview.explore-hint" />
										</span>
									</summary>
									<div className="row g-3 mt-1">
										<div className="col-lg">
											<div className="text-secondary small mb-2">
												<T id="crowdsec.insights.scenarios" />
											</div>
											<QuickFilters
												items={insights.data.topScenarios}
												onSelect={(value) => quickFilter(setScenario, value)}
											/>
										</div>
										<div className="col-lg">
											<div className="text-secondary small mb-2">
												<T id="crowdsec.insights.countries" />
											</div>
											<QuickFilters
												items={insights.data.topCountries}
												onSelect={(value) => quickFilter(setCountry, value)}
											/>
										</div>
										<div className="col-lg">
											<div className="text-secondary small mb-2">
												<T id="crowdsec.insights.asns" />
											</div>
											{/* the chips are labelled `AS64500` / `DIGITALOCEAN-ASN`, but the
										    free-text search matches as_name and as_number separately, so
										    the chip must go through the documented asn: field token */}
											<QuickFilters
												items={insights.data.topAsns}
												onSelect={(value) => quickFilter(setSearch, `asn:${value}`)}
											/>
										</div>
										<div className="col-lg">
											<div className="text-secondary small mb-2">
												<T id="crowdsec.insights.ips" />
											</div>
											<QuickFilters
												items={insights.data.topIps}
												onSelect={(value) => quickFilter(setSearch, value)}
											/>
										</div>
										<div className="col-lg">
											<div className="text-secondary small mb-2">
												<T id="crowdsec.insights.targets" />
											</div>
											<QuickFilters
												items={insights.data.topTargets}
												onSelect={(value) => quickFilter(setTarget, value)}
											/>
										</div>
									</div>
								</details>
							</>
						))}
					{tab === "attackers" && (
						<Attackers key={`${windowHours}-${attackerRefresh}`} windowHours={windowHours} />
					)}
					{tab === "activity" && (
						<AttackHistory
							{...{
								windowHours,
								page,
								setPage,
								search,
								setSearch,
								scenario,
								setScenario,
								country,
								setCountry,
								target,
								setTarget,
							}}
						/>
					)}
					{tab === "bans" && <ActiveBans />}
					{tab === "waf" && (
						<>
							<EnforcementTelemetry windowHours={windowHours} mode="waf" />
							<WafMonitoring metrics={metrics} />
						</>
					)}
					{tab === "bots" && <BotDetection metrics={metrics} />}
					{tab === "hosts" && <HostControls />}
					{tab === "system" && (
						<>
							<EnforcementTelemetry windowHours={windowHours} mode="enforcement" />
							<SystemMetrics metrics={metrics} />
						</>
					)}
				</div>
			</div>
			<KpiDetailsModal
				kind={kpi}
				insights={insights.data}
				metrics={metrics.data}
				anubis={anubis.data}
				onClose={() => setKpi(null)}
				onNavigate={setTab}
				onFilterScenario={(value) => quickFilter(setScenario, value)}
			/>
		</>
	);
};

export default CrowdsecDashboard;
