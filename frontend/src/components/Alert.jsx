import cn from "clsx";

export function Alert({ variant, onClose, className, children }) {
	const alertRole = variant === "danger" ? "alert" : undefined;
	return (
		<div role={alertRole} className={cn("alert", `alert-${variant}`, onClose && "alert-dismissible", className)}>
			{children}
			{onClose && <button type="button" className="btn-close" onClick={onClose} />}
		</div>
	);
}
