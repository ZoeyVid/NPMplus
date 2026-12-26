import { IconCopy, IconDotsVertical, IconTrash } from "@tabler/icons-react";
import {
	createColumnHelper,
	createPaginatedRowModel,
	createSortedRowModel,
	rowPaginationFeature,
	rowSortingFeature,
	sortFn_alphanumeric,
	sortFn_datetime,
	sortFn_text,
	tableFeatures,
	useTable,
} from "@tanstack/react-table";
import {
	EditButton,
	EmptyData,
	GravatarFormatter,
	HasPermission,
	IdFormatter,
	InUseFormatter,
	StatusFormatter,
	ValueWithDateFormatter,
} from "src/components";
import { TableLayout } from "src/components/Table/TableLayout";
import { intl, T } from "src/locale";

const features = tableFeatures({
	rowSortingFeature,
	sortedRowModel: createSortedRowModel(),
	rowPaginationFeature,
	paginatedRowModel: createPaginatedRowModel(),
	sortFns: {
		alphanumeric: sortFn_alphanumeric,
		datetime: sortFn_datetime,
		text: sortFn_text,
	},
});

export default function Table({
	type,
	data,
	isFetching,
	isFiltered,
	onEdit,
	onClone,
	onDelete,
	onNew,
	sorting,
	onSortingChange,
	showHeader,
	groupBy,
	renderGroupLabel,
}) {
	const section = type === "proxy" ? "npmplusProxyUpstreams" : "npmplusStreamUpstreams";
	const object = `${type}-upstream`;
	const hosts = type === "proxy" ? "proxy-hosts" : "streams";
	const columnHelper = createColumnHelper();
	const columns = [
		columnHelper.accessor((row) => row.owner?.name, {
			id: "owner",
			header: intl.formatMessage({ id: "column.owner" }),
			cell: (info) => {
				const value = info.row.original.owner;
				return (
					<GravatarFormatter
						url={value ? value.avatar : ""}
						name={value ? value.name : intl.formatMessage({ id: "user.deleted" })}
					/>
				);
			},
			meta: {
				className: "w-1",
			},
		}),
		columnHelper.accessor((row) => row.name, {
			id: "name",
			header: intl.formatMessage({ id: "column.name" }),
			cell: (info) => {
				const value = info.row.original;
				return <ValueWithDateFormatter value={value.name} createdOn={value.createdOn} />;
			},
		}),
		columnHelper.accessor((row) => intl.formatMessage({ id: `upstream.method.${row.method}` }), {
			id: "method",
			header: intl.formatMessage({ id: "upstream.method" }),
			cell: (info) => info.getValue(),
		}),
		columnHelper.accessor((row) => row.servers.length, {
			id: "servers",
			header: intl.formatMessage({ id: "upstream.servers" }),
			cell: (info) => <T id="upstream.servers.count" data={{ count: info.getValue() }} />,
		}),
		columnHelper.accessor((row) => (type === "proxy" ? row.proxyHostCount : row.streamCount), {
			id: "count",
			header: intl.formatMessage({ id: hosts }),
			cell: (info) => (
				<InUseFormatter proxyHosts={info.row.original.proxyHosts} streams={info.row.original.streams} />
			),
		}),
		columnHelper.accessor((row) => (row.nginxOnline ? "2online" : "1offline"), {
			id: "status",
			header: intl.formatMessage({ id: "column.status" }),
			cell: (info) => {
				const value = info.row.original;
				return <StatusFormatter enabled nginxOnline={value.nginxOnline} nginxErr={value.nginxErr} />;
			},
		}),
		columnHelper.accessor((row) => row.id, {
			id: "id",
			header: "ID",
			cell: (info) => <IdFormatter id={info.getValue()} notes={info.row.original.npmplusNotes} />,
			meta: {
				className: "text-end w-1",
			},
		}),
		columnHelper.display({
			id: "actions",
			cell: (info) => (
				<div className="d-flex justify-content-end gap-1">
					<EditButton section={section} onClick={() => onEdit?.(info.row.original.id)} />
					<HasPermission section={section} permission="manage" hideError>
						<span className="dropdown">
							<button
								type="button"
								title={intl.formatMessage(
									{ id: "object.actions" },
									{ object: intl.formatMessage({ id: object }), id: info.row.original.id },
								)}
								className="btn dropdown-toggle btn-action btn-sm px-1"
								data-bs-boundary="viewport"
								data-bs-toggle="dropdown"
								data-bs-popper-config='{"strategy":"fixed"}'
							>
								<IconDotsVertical />
							</button>
							<div className="dropdown-menu dropdown-menu-end">
								<span className="dropdown-header">
									<T
										id="object.actions-title"
										tData={{ object }}
										data={{ id: info.row.original.id }}
									/>
								</span>
								<button
									type="button"
									className="dropdown-item"
									onClick={() => {
										onClone?.(info.row.original.id);
									}}
								>
									<IconCopy size={16} />
									<T id="action.clone" />
								</button>
								{!(info.row.original.proxyHostCount || info.row.original.streamCount) && (
									<>
										<div className="dropdown-divider" />
										<button
											type="button"
											className="dropdown-item"
											onClick={() => {
												onDelete?.(info.row.original.id);
											}}
										>
											<IconTrash size={16} />
											<T id="action.delete" />
										</button>
									</>
								)}
							</div>
						</span>
					</HasPermission>
				</div>
			),
			meta: {
				className: "text-end w-1",
			},
		}),
	];

	const tableInstance = useTable({
		features,
		columns: columnHelper.columns(columns),
		data,
		getRowId: (row) => `${row.id}`,
		meta: {
			isFetching,
		},
		enableSortingRemoval: false,
		autoResetPageIndex: false,
		initialState: { pagination: { pageSize: 25 } },
		state: { sorting },
		onSortingChange,
	});

	return (
		<TableLayout
			tableInstance={tableInstance}
			isFiltered={isFiltered}
			showHeader={showHeader}
			groupBy={groupBy}
			renderGroupLabel={renderGroupLabel}
			emptyState={
				<EmptyData
					object={object}
					objects={`${type}-upstreams`}
					tableInstance={tableInstance}
					onNew={onNew}
					isFiltered={isFiltered}
					color={type === "proxy" ? "lime" : "blue"}
					permissionSection={section}
				/>
			}
		/>
	);
}
