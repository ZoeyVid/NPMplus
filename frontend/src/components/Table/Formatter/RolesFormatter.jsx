import cn from "clsx";
import { T } from "src/locale";

export function RolesFormatter({ isAdmin }) {
	return (
		<span className={cn("badge me-1", { "bg-yellow-lt": isAdmin })}>
			<T id={isAdmin ? "role.admin" : "role.standard-user"} />
		</span>
	);
}
