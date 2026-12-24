import { useMutation, useQueryClient } from "@tanstack/react-query";
import cn from "clsx";
import Alert from "react-bootstrap/Alert";
import { getProxyHost, updateProxyHost } from "src/api/backend";
import { useProxyHosts } from "src/hooks";
import { intl, T } from "src/locale";
import { showError, showObjectSuccess } from "src/notifications";
import { appsecToggleUpdate, hostChallengeState, type ProxyHostInput } from "./hostAppsec";
import { TableSkeleton } from "./LoadingSkeleton";

// The hosts tab surfaces the per-host AppSec switch that lives in the proxy-host
// editor as a first-class control. The proxy-host PUT is not partial-safe, so a
// toggle re-sends the host's whole editable payload with only
// npmplus_disable_crowdsec_appsec flipped. The complete host is re-fetched first
// (the list row may omit the access-list relations) so a toggle can never drop
// ACLs; the list row flips optimistically and is reconciled by a refetch.
const HostControls = () => {
	const queryClient = useQueryClient();
	const { data, isError, error } = useProxyHosts();
	const hosts = data as ProxyHostInput[] | undefined;

	const toggleAppsec = useMutation({
		mutationFn: async (host: ProxyHostInput) => {
			const full = (await getProxyHost(host.id)) as ProxyHostInput;
			return updateProxyHost(appsecToggleUpdate(full));
		},
		onMutate: async (host: ProxyHostInput) => {
			await queryClient.cancelQueries({ queryKey: ["proxy-hosts"] });
			const snapshot = queryClient.getQueriesData({ queryKey: ["proxy-hosts"] });
			queryClient.setQueriesData({ queryKey: ["proxy-hosts"] }, (old: unknown) =>
				Array.isArray(old)
					? old.map((entry) =>
							entry?.id === host.id
								? {
										...entry,
										npmplusDisableCrowdsecAppsec: entry.npmplusDisableCrowdsecAppsec !== true,
									}
								: entry,
						)
					: old,
			);
			return snapshot;
		},
		onError: (mutationError, _host, snapshot) => {
			if (snapshot) {
				for (const [key, cached] of snapshot) {
					queryClient.setQueryData(key, cached);
				}
			}
			showError(<T id={mutationError?.message || "error.unknown"} />);
		},
		onSettled: async () => {
			await queryClient.invalidateQueries({ queryKey: ["proxy-hosts"] });
		},
		onSuccess: () => {
			showObjectSuccess("proxy-host", "saved");
		},
	});

	return (
		<div id="crowdsec-host-controls">
			<div className="mb-3">
				<h3 className="mb-1">
					<T id="crowdsec.hosts.title" />
				</h3>
				<div className="text-secondary small">
					<T id="crowdsec.hosts.description" />
				</div>
			</div>
			{isError && !hosts ? (
				<Alert variant="danger">
					<T id={error?.message || "error.unknown"} />
				</Alert>
			) : !hosts ? (
				<TableSkeleton />
			) : (
				<div className="card">
					<div className="card-body">
						{hosts.length === 0 ? (
							<div className="py-5 text-center text-secondary">
								<T id="object.empty" tData={{ objects: "proxy-hosts" }} />
							</div>
						) : (
							hosts.map((host) => {
								const exempt = hostChallengeState(host) === "exempt";
								return (
									<div
										className="d-flex flex-wrap justify-content-between align-items-center gap-3 py-3 border-bottom"
										key={host.id}
									>
										<div className="d-flex flex-column gap-1">
											<span className="fw-semibold text-break">
												{host.domainNames?.join(", ")}
											</span>
											<div>
												<span className={`badge bg-${exempt ? "orange" : "lime"}-lt`}>
													<T
														id={
															exempt
																? "crowdsec.hosts.state-exempt"
																: "crowdsec.hosts.state-protected"
														}
													/>
												</span>
											</div>
										</div>
										<span className="form-check form-check-single form-switch mb-0">
											<input
												aria-label={intl.formatMessage({ id: "crowdsec.hosts.title" })}
												checked={!exempt}
												className={cn("form-check-input", { "bg-lime": !exempt })}
												disabled={toggleAppsec.isPending}
												onChange={() => toggleAppsec.mutate(host)}
												type="checkbox"
											/>
										</span>
									</div>
								);
							})
						)}
					</div>
				</div>
			)}
		</div>
	);
};

export default HostControls;
