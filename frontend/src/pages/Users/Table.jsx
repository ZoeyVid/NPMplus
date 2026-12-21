import {
	IconDevices,
	IconDevicesX,
	IconDotsVertical,
	IconEdit,
	IconLock,
	IconPower,
	IconShield,
	IconShieldOff,
	IconTrash,
} from "@tabler/icons-react";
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
	EmailFormatter,
	EmptyData,
	GravatarFormatter,
	RolesFormatter,
	TrueFalseFormatter,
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
	data,
	isFiltered,
	isFetching,
	currentUserId,
	onEditUser,
	onEditPermissions,
	onSetPassword,
	onResetMfa,
	onShowSessions,
	onRevokeSessions,
	onDeleteUser,
	onDisableToggle,
	onNewUser,
}) {
	const columnHelper = createColumnHelper();
	const columns = [
		columnHelper.accessor((row) => row.name, {
			id: "avatar",
			cell: (info) => {
				const value = info.row.original;
				return <GravatarFormatter url={value.avatar} name={value.name} />;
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
				// Hack to reuse domains formatter
				return (
					<ValueWithDateFormatter
						value={value.name}
						createdOn={value.createdOn}
						disabled={value.isDisabled}
					/>
				);
			},
		}),
		columnHelper.accessor((row) => row.email, {
			id: "email",
			header: intl.formatMessage({ id: "column.email" }),
			cell: (info) => <EmailFormatter email={info.getValue()} />,
		}),
		columnHelper.accessor((row) => row.npmplusIsAdmin, {
			id: "roles",
			header: intl.formatMessage({ id: "column.roles" }),
			cell: (info) => <RolesFormatter isAdmin={info.getValue()} />,
		}),
		columnHelper.accessor((row) => row.mfaEnabled, {
			id: "mfaEnabled",
			header: intl.formatMessage({ id: "user.mfa" }),
			cell: (info) => <TrueFalseFormatter value={info.getValue()} />,
		}),
		columnHelper.accessor((row) => row.isDisabled, {
			id: "isDisabled",
			header: intl.formatMessage({ id: "column.status" }),
			cell: (info) => <TrueFalseFormatter value={!info.getValue()} />,
		}),
		columnHelper.accessor((row) => row.id, {
			id: "id",
			header: "ID",
			cell: (info) => info.getValue(),
			meta: {
				className: "text-end w-1",
			},
		}),
		columnHelper.display({
			id: "actions",
			cell: (info) => (
				<span className="dropdown">
					<button
						type="button"
						title={intl.formatMessage(
							{ id: "object.actions" },
							{ object: intl.formatMessage({ id: "user" }), id: info.row.original.id },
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
								tData={{ object: "user" }}
								data={{ id: info.row.original.id }}
							/>
						</span>
						<button
							type="button"
							className="dropdown-item"
							onClick={() => {
								onEditUser?.(info.row.original.id);
							}}
						>
							<IconEdit size={16} />
							<T id="action.edit" />
						</button>
						{currentUserId !== info.row.original.id ? (
							<>
								{!info.row.original.npmplusIsAdmin && (
									<button
										type="button"
										className="dropdown-item"
										onClick={() => {
											onEditPermissions?.(info.row.original.id, info.row.original.name);
										}}
									>
										<IconShield size={16} />
										<T id="action.permissions" />
									</button>
								)}
								<button
									type="button"
									className="dropdown-item"
									onClick={() => {
										onSetPassword?.(info.row.original.id);
									}}
								>
									<IconLock size={16} />
									<T id="user.set-password" />
								</button>
								{info.row.original.mfaEnabled && (
									<button
										type="button"
										className="dropdown-item"
										onClick={() => {
											onResetMfa?.(info.row.original.id);
										}}
									>
										<IconShieldOff size={16} />
										<T id="user.reset-mfa" />
									</button>
								)}
								<button
									type="button"
									className="dropdown-item"
									onClick={() => {
										onShowSessions?.(info.row.original.id);
									}}
								>
									<IconDevices size={16} />
									<T id="user.sessions" />
								</button>
								<button
									type="button"
									className="dropdown-item"
									onClick={() => {
										onRevokeSessions?.(info.row.original.id);
									}}
								>
									<IconDevicesX size={16} />
									<T id="user.revoke-sessions" />
								</button>
								<button
									type="button"
									className="dropdown-item"
									onClick={() => {
										onDisableToggle?.(info.row.original.id, info.row.original.isDisabled);
									}}
								>
									<IconPower size={16} />
									<T id={info.row.original.isDisabled ? "action.enable" : "action.disable"} />
								</button>
								<div className="dropdown-divider" />
								<button
									type="button"
									className="dropdown-item"
									onClick={() => {
										onDeleteUser?.(info.row.original.id);
									}}
								>
									<IconTrash size={16} />
									<T id="action.delete" />
								</button>
							</>
						) : null}
					</div>
				</span>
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
	});

	return (
		<TableLayout
			tableInstance={tableInstance}
			isFiltered={isFiltered}
			emptyState={
				<EmptyData
					object="user"
					objects="users"
					tableInstance={tableInstance}
					onNew={onNewUser}
					isFiltered={isFiltered}
					color="orange"
				/>
			}
		/>
	);
}
