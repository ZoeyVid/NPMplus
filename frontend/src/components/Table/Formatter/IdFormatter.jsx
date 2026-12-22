import { Popover } from "src/components";

export function IdFormatter({ id, notes }) {
	if (!notes) return id;

	return (
		<Popover
			placement="bottom"
			content={
				<div className="text-truncate-5" style={{ whiteSpace: "pre-wrap" }}>
					{notes}
				</div>
			}
		>
			<button type="button" className="p-0 border-0 bg-transparent text-reset">
				{id}
			</button>
		</Popover>
	);
}
