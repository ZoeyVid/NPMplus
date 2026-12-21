import { IconEye } from "@tabler/icons-react";
import {
	createColumnHelper,
	createSortedRowModel,
	rowSortingFeature,
	sortFn_alphanumeric,
	sortFn_datetime,
	sortFn_text,
	tableFeatures,
	useTable,
} from "@tanstack/react-table";
import { EventFormatter, GravatarFormatter } from "src/components";
import { TableLayout } from "src/components/Table/TableLayout";
import { intl, T } from "src/locale";

const features = tableFeatures({
	rowSortingFeature,
	sortedRowModel: createSortedRowModel(),
	sortFns: {
		alphanumeric: sortFn_alphanumeric,
		datetime: sortFn_datetime,
		text: sortFn_text,
	},
});

export default function Table({ data, isFetching, onSelectItem }) {
	const columnHelper = createColumnHelper();
	const columns = [
		columnHelper.accessor((row) => row.user?.name, {
			id: "avatar",
			cell: (info) => {
				const value = info.row.original.user;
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
		columnHelper.accessor((row) => row.createdOn, {
			id: "log",
			header: intl.formatMessage({ id: "column.event" }),
			cell: (info) => <EventFormatter row={info.row.original} />,
		}),
		columnHelper.accessor((row) => row.npmplusIp, {
			id: "ip",
			header: intl.formatMessage({ id: "audit-log.ip" }),
			cell: (info) => info.getValue() || "-",
			meta: {
				className: "d-none d-sm-table-cell",
			},
		}),
		columnHelper.display({
			id: "details",
			cell: (info) => (
				<button
					type="button"
					aria-label={intl.formatMessage({ id: "action.view-details" })}
					className="btn btn-action btn-sm px-1"
					onClick={(e) => {
						e.preventDefault();
						onSelectItem?.(info.row.original.id);
					}}
				>
					<IconEye size={18} className="d-sm-none" aria-hidden="true" />
					<span className="d-none d-sm-inline">
						<T id="action.view-details" />
					</span>
				</button>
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
	});

	return <TableLayout tableInstance={tableInstance} />;
}
