// ---------------------------------------------------------------------------
// Modal systems — which to use where:
//
// 1. PREFERRED (native <dialog>): this file. `showModal(Comp, props)` opens a
//    modal rendered by <ModalProvider>; <Modal> + <Modal.Header> build the
//    chrome. Gives context-based close, backdrop/static-backdrop handling and
//    dirty-form "unsaved changes" guarding. Use it for confirmation/action
//    modals and for every new modal.
//
// 2. LEGACY EXCEPTION (react-bootstrap Modal): a few CrowdSec dashboard
//    drill-downs render react-bootstrap's <Modal> directly instead of going
//    through showModal — KpiDetailsModal.tsx and CrsControl.tsx. Converging
//    them onto the native system is possible but deferred (large, working
//    components, no behavior bug). Do not add new react-bootstrap modals.
// ---------------------------------------------------------------------------
import cn from "clsx";
import { createContext, use, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "src/components/Button";
import { intl, T } from "src/locale";

const ModalContext = createContext(undefined);
// links a dialog to its visible title so screen readers announce what the
// dialog is for; the native <dialog> element carries the dialog semantics
const TitleIdContext = createContext(undefined);

let modals = [];
let nextKey = 0;
const listeners = new Set();

const setModals = (next) => {
	modals = next;
	for (const listener of listeners) listener();
};

const subscribe = (listener) => {
	listeners.add(listener);
	return () => listeners.delete(listener);
};

const showModal = (Comp, props) => {
	const key = nextKey++;
	const remove = () => setModals(modals.filter((modal) => modal.key !== key));
	setModals([...modals, { key, Comp, props, remove }]);
};

function Modal({ locked, backdrop, size, scrollable, centered, children }) {
	const ref = useRef(null);
	const titleId = useId();
	const pointerDownOnBackdrop = useRef(false);
	const [open, setOpen] = useState(false);
	const close = locked ? undefined : use(ModalContext);

	useLayoutEffect(() => {
		const dialog = ref.current;
		dialog.showModal();
		setOpen(true);
		return () => dialog.close();
	}, []);

	return (
		<dialog
			ref={ref}
			aria-labelledby={titleId}
			className="modal p-0 m-0 border-0 bg-transparent mw-100 mh-100 text-reset d-block"
			tabIndex={-1}
			onKeyDown={(e) => {
				if (e.key !== "Escape" || e.defaultPrevented) return;
				e.preventDefault();
				close?.();
			}}
			onCancel={(e) => {
				e.preventDefault();
				close?.();
			}}
			onClose={(e) => {
				if (e.currentTarget.open) return;
				e.currentTarget.showModal();
				close?.();
			}}
			onPointerDown={(e) => {
				pointerDownOnBackdrop.current = e.target === e.currentTarget;
			}}
			onClick={(e) => {
				if (backdrop !== "static" && pointerDownOnBackdrop.current && e.target === e.currentTarget) close?.();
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
					<TitleIdContext value={titleId}>
						<ModalContext value={close}>{open && children}</ModalContext>
					</TitleIdContext>
				</div>
			</div>
		</dialog>
	);
}

Modal.Header = ({ children }) => {
	const close = use(ModalContext);
	const titleId = use(TitleIdContext);
	return (
		<div className="modal-header">
			<div id={titleId} className="modal-title h4">
				{children}
			</div>
			{close && (
				<button
					type="button"
					className="btn-close"
					aria-label={intl.formatMessage({ id: "action.close" })}
					onClick={close}
				/>
			)}
		</div>
	);
};

const ModalEntry = ({ Comp, props, remove }) => {
	const formRef = useRef(null);
	const [discarding, setDiscarding] = useState(false);

	useEffect(() => {
		const warnBeforeUnload = (e) => {
			if (formRef.current?.dirty) e.preventDefault();
		};
		addEventListener("beforeunload", warnBeforeUnload);
		return () => removeEventListener("beforeunload", warnBeforeUnload);
	}, []);

	const close = () => {
		if (formRef.current?.isSubmitting) return;
		if (formRef.current?.dirty) {
			setDiscarding(true);
		} else {
			remove();
		}
	};

	const keepEditing = () => setDiscarding(false);

	return (
		<>
			<ModalContext value={close}>
				<Comp {...props} close={close} remove={remove} formRef={formRef} />
			</ModalContext>
			{discarding && (
				<ModalContext value={keepEditing}>
					<Modal backdrop="static" centered>
						<Modal.Header>
							<T id="unsaved-changes" />
						</Modal.Header>
						<div className="modal-body">
							<T id="unsaved-changes.content" />
						</div>
						<div className="modal-footer">
							<Button onClick={keepEditing} autoFocus>
								<T id="action.keep-editing" />
							</Button>
							<Button actionType="primary" className="ms-auto btn-red" onClick={remove}>
								<T id="action.discard" />
							</Button>
						</div>
					</Modal>
				</ModalContext>
			)}
		</>
	);
};

const ModalProvider = ({ children }) => (
	<>
		{children}
		{useSyncExternalStore(subscribe, () => modals).map(({ key, Comp, props, remove }) => (
			<ModalEntry key={key} Comp={Comp} props={props} remove={remove} />
		))}
	</>
);

export { Modal, ModalProvider, showModal };
