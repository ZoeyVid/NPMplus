import { formatDateTime, T } from "src/locale";

export function ValueWithDateFormatter({ value, createdOn }) {
	return (
		<div className="flex-fill">
			<div className="font-weight-medium">
				<div className="font-weight-medium">{value}</div>
			</div>
			<div className="text-secondary small text-nowrap mt-1">
				<T id="created-on" data={{ date: formatDateTime(createdOn) }} />
			</div>
		</div>
	);
}
