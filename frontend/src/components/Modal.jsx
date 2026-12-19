import cn from "clsx";
import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";

const ModalContext = createContext(undefined);

function Modal({ show, onHide, backdrop, size, scrollable, centered, children }) {
	const ref = useRef(null);
	const pointerDownOnBackdrop = useRef(false);
	const [open, setOpen] = useState(false);

	useLayoutEffect(() => {
		if (!show) return;
		const dialog = ref.current;
		dialog.showModal();
		setOpen(true);
		return () => {
			dialog.close();
			setOpen(false);
		};
	}, [show]);

	return (
		<dialog
			ref={ref}
			className={cn("modal p-0 m-0 border-0 bg-transparent mw-100 mh-100 text-reset", show && "d-block")}
			tabIndex={-1}
			onKeyDown={(e) => {
				if (e.key !== "Escape" || e.defaultPrevented) return;
				e.preventDefault();
				onHide?.();
			}}
			onCancel={(e) => {
				e.preventDefault();
				onHide?.();
			}}
			onClose={(e) => {
				if (!show || e.currentTarget.open) return;
				e.currentTarget.showModal();
				onHide?.();
			}}
			onPointerDown={(e) => {
				pointerDownOnBackdrop.current = e.target === e.currentTarget;
			}}
			onClick={(e) => {
				if (backdrop !== "static" && pointerDownOnBackdrop.current && e.target === e.currentTarget) onHide?.();
			}}
		>
			<div
				className={cn(
					"modal-dialog",
					size && `modal-${size}`,
					scrollable && "modal-dialog-scrollable",
					centered && "modal-dialog-centered",
				)}
			>
				<div className="modal-content">
					<ModalContext value={onHide}>{open && children}</ModalContext>
				</div>
			</div>
		</dialog>
	);
}

Modal.Header = ({ closeButton, children }) => {
	const onHide = useContext(ModalContext);
	return (
		<div className="modal-header">
			{children}
			{closeButton && <button type="button" className="btn-close" onClick={onHide} />}
		</div>
	);
};

Modal.Title = ({ children }) => <div className="modal-title h4">{children}</div>;

Modal.Body = ({ className, children }) => <div className={cn("modal-body", className)}>{children}</div>;

Modal.Footer = ({ children }) => <div className="modal-footer">{children}</div>;

export { Modal };
