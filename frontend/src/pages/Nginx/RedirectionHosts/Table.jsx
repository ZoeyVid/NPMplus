import { IconCopy, IconDotsVertical, IconPower, IconTrash } from "@tabler/icons-react";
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
	CertificateFormatter,
	DomainsFormatter,
	EditButton,
	EmptyData,
	GravatarFormatter,
	HasPermission,
	IdFormatter,
	StatusFormatter,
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
	data,
	isFetching,
	onEdit,
	onClone,
	onDelete,
	onDisableToggle,
	onNew,
	isFiltered,
	sorting,
	onSortingChange,
	showHeader,
	groupBy,
	renderGroupLabel,
}) {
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
		columnHelper.accessor((row) => row.domainNames.join(", "), {
			id: "domainNames",
			header: intl.formatMessage({ id: "column.source" }),
			cell: (info) => {
				const value = info.row.original;
				return (
					<DomainsFormatter
						domains={value.domainNames}
						createdOn={value.createdOn}
						ssl={Number.isInteger(value.certificateId)}
					/>
				);
			},
		}),
		columnHelper.accessor((row) => row.forwardHttpCode, {
			id: "forwardHttpCode",
			header: intl.formatMessage({ id: "column.http-code" }),
			cell: (info) => info.getValue(),
		}),
		columnHelper.accessor((row) => row.forwardScheme, {
			id: "forwardScheme",
			header: intl.formatMessage({ id: "column.scheme" }),
			cell: (info) => (info.getValue() === "$scheme" ? "keep" : info.getValue()),
		}),
		columnHelper.accessor((row) => row.forwardDomainName, {
			id: "forwardDomainName",
			header: intl.formatMessage({ id: "column.destination" }),
			cell: (info) =>
				info.getValue().includes("$") ? (
					info.getValue()
				) : (
					<a
						href={`${info.row.original.forwardScheme.replace("$scheme", Number.isInteger(info.row.original.certificateId) ? "https" : "http")}://${info.getValue()}`}
						target="_blank"
						rel="noopener"
					>
						{info.getValue()}
					</a>
				),
		}),
		columnHelper.accessor((row) => row.certificate?.provider ?? (row.certificateId === 0 ? "dummy" : "http-only"), {
			id: "certificate",
			header: intl.formatMessage({ id: "column.ssl" }),
			cell: (info) => (
				<CertificateFormatter
					certificate={info.row.original.certificate}
					certificateId={info.row.original.certificateId}
					mtlsCertificate={info.row.original.mtlsCertificate}
					mtlsVerifyClientOptional={info.row.original.npmplusMtlsVerifyClientOptional}
				/>
			),
		}),
		columnHelper.accessor(
			(row) => {
				if (!row.enabled) return "3disabled";
				if (row.npmplusNginxOnline) return "2online";
				return "1offline";
			},
			{
				id: "enabled",
				header: intl.formatMessage({ id: "column.status" }),
				cell: (info) => {
					const value = info.row.original;
					return (
						<StatusFormatter
							enabled={value.enabled}
							nginxOnline={value.npmplusNginxOnline}
							nginxErr={value.npmplusNginxErr}
						/>
					);
				},
			},
		),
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
					<EditButton section="redirectionHosts" onClick={() => onEdit?.(info.row.original.id)} />
					<HasPermission section="redirectionHosts" permission="manage" hideError>
						<span className="dropdown">
							<button
								type="button"
								title={intl.formatMessage(
									{ id: "object.actions" },
									{
										object: intl.formatMessage({ id: "redirection-host" }),
										id: info.row.original.id,
									},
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
										tData={{ object: "redirection-host" }}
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
								<button
									type="button"
									className="dropdown-item"
									onClick={() => {
										onDisableToggle?.(info.row.original.id, !info.row.original.enabled);
									}}
								>
									<IconPower size={16} />
									<T id={info.row.original.enabled ? "action.disable" : "action.enable"} />
								</button>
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
					object="redirection-host"
					objects="redirection-hosts"
					tableInstance={tableInstance}
					onNew={onNew}
					isFiltered={isFiltered}
					color="yellow"
					permissionSection="redirectionHosts"
				/>
			}
		/>
	);
}
