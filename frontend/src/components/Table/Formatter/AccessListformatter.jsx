import { Popover } from "src/components";
import { intl } from "src/locale";
import { showAccessListModal } from "src/modals";

export function AccessListFormatter({ access, type, locations }) {
	const hasLocationAcls = locations.some((loc) => loc.accessLists.length > 0);

	let triggerLabel =
		type === "custom"
			? intl.formatMessage({ id: "access-list.custom" })
			: intl.formatMessage({ id: "access-list.public" });

	if (access.length === 1) {
		triggerLabel = access[0].name;
	}
	const popover = access.map((acl) => <div key={acl.id}>{acl.name}</div>);

	const label = hasLocationAcls ? <strong>{triggerLabel}</strong> : triggerLabel;

	if (access.length === 1) {
		return (
			<button
				type="button"
				className="btn btn-link p-0 border-0 text-decoration-none align-baseline"
				onClick={(e) => {
					e.preventDefault();
					showAccessListModal(access[0].id);
				}}
			>
				{label}
			</button>
		);
	}
	if (access.length > 1) {
		return (
			<Popover placement="bottom" content={popover}>
				<button type="button" className="p-0 border-0 bg-transparent text-reset">
					{label}
				</button>
			</Popover>
		);
	}
	return label;
}
