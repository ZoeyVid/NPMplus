import cn from "clsx";

export function Alert({ variant, show = true, dismissible, onClose, className, children }) {
	if (!show) return null;
	return (
		<div className={cn("alert", `alert-${variant}`, dismissible && "alert-dismissible", className)}>
			{children}
			{dismissible && <button type="button" className="btn-close" onClick={onClose} />}
		</div>
	);
}
