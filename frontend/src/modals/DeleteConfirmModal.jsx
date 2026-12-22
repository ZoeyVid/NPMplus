import { IconAlertTriangle } from "@tabler/icons-react";
import { Form, Formik } from "formik";
import { useState } from "react";
import { Alert, Button, Modal, showModal } from "src/components";
import { T } from "src/locale";
import { resolveConfirmContent } from "./deleteConfirmContent";

const showDeleteConfirmModal = (props) => {
	showModal(DeleteConfirmModal, props);
};

const DeleteConfirmModal = ({
	title,
	tTitle,
	confirmLabel,
	children,
	subject,
	details,
	onConfirm,
	centered,
	remove,
	close,
	formRef,
}) => {
	const [error, setError] = useState(null);
	const confirmContent = resolveConfirmContent(confirmLabel, tTitle);

	const onSubmit = async () => {
		setError(null);
		try {
			await onConfirm();
			remove();
		} catch (err) {
			setError(<T id={err.message} />);
		}
	};

	return (
		<Modal backdrop="static" centered={centered}>
			<Formik innerRef={formRef} initialValues={{}} onSubmit={onSubmit}>
				{() => (
					<Form>
						<Modal.Header>{tTitle ? <T id={tTitle} /> : title}</Modal.Header>
						<div className="modal-body">
							{error && (
								<Alert variant="danger" onClose={() => setError(null)}>
									{error}
								</Alert>
							)}
							<div className="text-center mb-3">
								<IconAlertTriangle className="icon mb-2 text-danger icon-lg" />
							</div>
							<div className="text-center mb-3">
								{children}
								{subject ? <div className="mt-2 fw-bold text-break">{subject}</div> : null}
								{details ? <div className="mt-1 text-secondary small text-break">{details}</div> : null}
							</div>
						</div>
						<div className="modal-footer">
							<Button onClick={close} autoFocus>
								<T id="cancel" />
							</Button>
							<Button type="submit" actionType="primary" className="ms-auto btn-red">
								{confirmContent.kind === "node" ? (
									confirmContent.value
								) : (
									<T id={confirmContent.value} />
								)}
							</Button>
						</div>
					</Form>
				)}
			</Formik>
		</Modal>
	);
};

export { showDeleteConfirmModal };
