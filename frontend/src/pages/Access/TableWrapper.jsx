import { IconSearch } from "@tabler/icons-react";
import { useState } from "react";
import { deleteAccessList } from "src/api/backend";
import { Alert, Button, HasPermission, LoadingPage } from "src/components";
import { useAccessLists } from "src/hooks";
import { intl, T } from "src/locale";
import { showAccessListModal, showDeleteConfirmModal } from "src/modals";
import { showObjectSuccess } from "src/notifications";
import Table from "./Table";

export default function TableWrapper() {
	const [search, setSearch] = useState("");
	const { isFetching, isPending, isError, error, data } = useAccessLists(["owner", "items", "clients"]);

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
		filtered = data?.filter(
			(item) => item.name.toLowerCase().includes(search) || item.npmplusGroup.toLowerCase().includes(search),
		);
	}

	const displayedLists = filtered ?? data ?? [];

	return (
		<div className="card mt-4">
			<div className="card-status-top bg-cyan" />
			<div className="card-table">
				<div className="card-header">
					<div className="row w-full">
						<div className="col">
							<h2 className="mt-1 mb-0">
								<T id="access-lists" />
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
								<HasPermission section="accessLists" permission="manage" hideError>
									{data?.length ? (
										<Button
											size="sm"
											className="btn-cyan"
											onClick={() => showAccessListModal("new")}
										>
											<T id="object.add" tData={{ object: "access-list" }} />
										</Button>
									) : null}
								</HasPermission>
							</div>
						</div>
					</div>
				</div>
				<Table
					data={displayedLists}
					groupBy={displayedLists.some((item) => item.npmplusGroup) ? (item) => item.npmplusGroup : undefined}
					renderGroupLabel={(key) => (key === "" ? <T id="access-list.no-group" /> : key)}
					isFetching={isFetching}
					isFiltered={search}
					onEdit={(id) => showAccessListModal(id)}
					onDelete={(id) => {
						const accessList = data?.find((item) => item.id === id);
						showDeleteConfirmModal({
							title: <T id="object.delete" tData={{ object: "access-list" }} />,
							onConfirm: async () => {
								await deleteAccessList(id);
								showObjectSuccess("access-list", "deleted");
							},
							children: <T id="object.delete.content" tData={{ object: "access-list" }} />,
							subject: accessList?.name,
							details: accessList?.proxyHostCount ? (
								<T id="proxy-hosts.count" data={{ count: accessList.proxyHostCount }} />
							) : null,
						});
					}}
					onNew={() => showAccessListModal("new")}
				/>
			</div>
		</div>
	);
}
