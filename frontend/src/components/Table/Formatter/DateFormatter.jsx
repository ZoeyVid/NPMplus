import cn from "clsx";
import { formatDateTime, formatRelativeTime } from "src/locale";

export function DateFormatter({ value }) {
	return (
		<span className={cn({ "text-danger": Date.parse(value) < Date.now() })} title={formatRelativeTime(value)}>
			{formatDateTime(value)}
		</span>
	);
}
