import cn from "clsx";

export function Alert({ variant, onClose, className, children }) {
	return (
		<div className={cn("alert", `alert-${variant}`, onClose && "alert-dismissible", className)}>
			{children}
			{onClose && <button type="button" className="btn-close" onClick={onClose} />}
		</div>
	);
}
