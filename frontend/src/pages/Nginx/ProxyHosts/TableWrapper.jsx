import { IconSearch } from "@tabler/icons-react";
import { useState } from "react";
import { deleteProxyHost, toggleProxyHost } from "src/api/backend";
import { Alert, Button, HasPermission, LoadingPage } from "src/components";
import { useProxyHosts, useUpstreams } from "src/hooks";
import { intl, T } from "src/locale";
import { showDeleteConfirmModal, showProxyHostModal } from "src/modals";
import { forwardSummary } from "src/modules/Forward";
import { showError, showObjectSuccess } from "src/notifications";
import Table from "./Table";

export default function TableWrapper() {
	const [search, setSearch] = useState("");
	const [sorting, setSorting] = useState([{ id: "enabled", desc: false }]);
	const { isFetching, isPending, isError, error, data } = useProxyHosts([
		"owner",
		"access_lists",
		"certificate",
		"mtls_certificate",
	]);
	const { data: upstreams, isPending: upstreamsPending } = useUpstreams("proxy");

	// this can happen if someone deletes the last item while searching
	if (search !== "" && !data?.length) setSearch("");

	if (isPending || upstreamsPending) {
		return <LoadingPage />;
	}

	if (isError) {
		return <Alert variant="danger">{error?.message}</Alert>;
	}

	const handleDisableToggle = async (id, enabled) => {
		try {
			await toggleProxyHost(id, enabled);
			showObjectSuccess("proxy-host", enabled ? "enabled" : "disabled");
		} catch (err) {
			showError(<T id={err.message} />);
		}
	};

	const isOwnHost = (host) =>
		host?.enabled &&
		host.domainNames.some((domain) => URL.parse(`http://${domain}`)?.hostname === location.hostname);

	let filtered = null;
	if (search) {
		filtered = data?.filter((item) => {
			const directory = item.npmplusDirectory.toLowerCase();
			return (
				item.domainNames.some((domain) => domain.toLowerCase().includes(search)) ||
				forwardSummary(item, upstreams).toLowerCase().includes(search) ||
				directory.includes(search)
			);
		});
	}

	const displayedHosts = filtered ?? data ?? [];
	const groupingActive = displayedHosts.some((item) => item.npmplusDirectory);

	const sharedTableProps = {
		upstreams,
		isFiltered: search,
		isFetching,
		sorting,
		onSortingChange: setSorting,
		onEdit: (id) => showProxyHostModal(id),
		onClone: (id) => showProxyHostModal(id, true),
		onDelete: (id) => {
			const host = data?.find((item) => item.id === id);
			showDeleteConfirmModal({
				title: <T id="object.delete" tData={{ object: "proxy-host" }} />,
				onConfirm: async () => {
					await deleteProxyHost(id);
					showObjectSuccess("proxy-host", "deleted");
				},
				children: isOwnHost(host) ? (
					<T id="proxy-host.self-warning" />
				) : (
					<T id="object.delete.content" tData={{ object: "proxy-host" }} />
				),
				subject: host?.domainNames.join(", "),
				details: host && forwardSummary(host),
			});
		},
		onDisableToggle: (id, enabled) => {
			const host = data?.find((item) => item.id === id);
			if (!isOwnHost(host)) return handleDisableToggle(id, enabled);
			showDeleteConfirmModal({
				tTitle: "action.disable",
				onConfirm: () => handleDisableToggle(id, enabled),
				children: <T id="proxy-host.self-warning" />,
				subject: host.domainNames.join(", "),
				details: forwardSummary(host, upstreams),
			});
		},
		onNew: () => showProxyHostModal("new"),
	};

	return (
		<div className="card mt-4">
			<div className="card-status-top bg-lime" />
			<div className="card-table">
				<div className="card-header">
					<div className="row w-full">
						<div className="col">
							<h2 className="mt-1 mb-0">
								<T id="proxy-hosts" />
							</h2>
						</div>
						<div className="col-md-auto col-sm-12">
							<div className="ms-auto d-flex flex-wrap btn-list">
								{data?.length ? (
									<div className="input-group input-group-sm input-group-flat w-auto">
										<span className="input-group-text">
											<IconSearch size={16} />
										</span>
										<input
											type="search"
											placeholder={intl.formatMessage({ id: "action.search" })}
											className="form-control"
											autoComplete="off"
											onChange={(e) => setSearch(e.target.value.toLowerCase().trim())}
										/>
									</div>
								) : null}
								<HasPermission section="proxyHosts" permission="manage" hideError>
									{data?.length ? (
										<Button
											size="sm"
											className="btn-lime"
											onClick={() => showProxyHostModal("new")}
										>
											<T id="object.add" tData={{ object: "proxy-host" }} />
										</Button>
									) : null}
								</HasPermission>
							</div>
						</div>
					</div>
				</div>
				<Table
					data={displayedHosts}
					groupBy={groupingActive ? (item) => item.npmplusDirectory : undefined}
					renderGroupLabel={(key) => (key === "" ? <T id="proxy-host.no-directory" /> : key)}
					{...sharedTableProps}
				/>
			</div>
		</div>
	);
}
