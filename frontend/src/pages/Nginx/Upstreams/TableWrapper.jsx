import { IconSearch } from "@tabler/icons-react";
import { useState } from "react";
import { deleteUpstream } from "src/api/backend";
import { Alert, Button, HasPermission, LoadingPage } from "src/components";
import { useUpstreams } from "src/hooks";
import { intl, T } from "src/locale";
import { showDeleteConfirmModal, showUpstreamModal } from "src/modals";
import { showObjectSuccess } from "src/notifications";
import Table from "./Table";

export default function TableWrapper({ type }) {
	const [search, setSearch] = useState("");
	const [sorting, setSorting] = useState([{ id: "name", desc: false }]);
	const { isFetching, isPending, isError, error, data } = useUpstreams(type, ["owner"]);
	const object = `${type}-upstream`;
	const color = type === "proxy" ? "lime" : "blue";

	// this can happen if someone deletes the last item while searching
	if (search !== "" && !data?.length) setSearch("");

	if (isPending) {
		return <LoadingPage />;
	}

	if (isError) {
		return <Alert variant="danger">{error?.message}</Alert>;
	}

	let filtered = null;
	if (search) {
		filtered = data?.filter((item) => {
			const directory = item.npmplusDirectory.toLowerCase();
			return (
				item.name.toLowerCase().includes(search) ||
				item.servers.some(({ host }) => host.toLowerCase().includes(search)) ||
				directory.includes(search)
			);
		});
	}

	const displayedUpstreams = filtered ?? data ?? [];
	const groupingActive = displayedUpstreams.some((item) => item.npmplusDirectory);

	const sharedTableProps = {
		type,
		isFiltered: search,
		isFetching,
		sorting,
		onSortingChange: setSorting,
		onEdit: (id) => showUpstreamModal(type, id),
		onClone: (id) => showUpstreamModal(type, id, true),
		onDelete: (id) => {
			const upstream = data?.find((item) => item.id === id);
			const count = type === "proxy" ? upstream?.proxyHostCount : upstream?.streamCount;
			showDeleteConfirmModal({
				title: <T id="object.delete" tData={{ object }} />,
				onConfirm: async () => {
					await deleteUpstream(type, id);
					showObjectSuccess(object, "deleted");
				},
				children: <T id="object.delete.content" tData={{ object }} />,
				subject: upstream?.name,
				details: count ? (
					<T id={`${type === "proxy" ? "proxy-hosts" : "streams"}.count`} data={{ count }} />
				) : null,
			});
		},
		onNew: () => showUpstreamModal(type, "new"),
	};

	return (
		<div className="card mt-4">
			<div className={`card-status-top bg-${color}`} />
			<div className="card-table">
				<div className="card-header">
					<div className="row w-full">
						<div className="col">
							<h2 className="mt-1 mb-0">
								<T id={`${type}-upstreams`} />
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
								<HasPermission
									section={type === "proxy" ? "npmplusProxyUpstreams" : "npmplusStreamUpstreams"}
									permission="manage"
									hideError
								>
									{data?.length ? (
										<Button
											size="sm"
											className={`btn-${color}`}
											onClick={() => showUpstreamModal(type, "new")}
										>
											<T id="object.add" tData={{ object }} />
										</Button>
									) : null}
								</HasPermission>
							</div>
						</div>
					</div>
				</div>
				<Table
					data={displayedUpstreams}
					groupBy={groupingActive ? (item) => item.npmplusDirectory : undefined}
					renderGroupLabel={(key) => (key === "" ? <T id="upstream.no-directory" /> : key)}
					{...sharedTableProps}
				/>
			</div>
		</div>
	);
}
