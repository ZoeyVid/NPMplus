import { useEffect, useState } from "react";
import { renewCertificate } from "src/api/backend";
import { Alert, Button, CodeBlock, Loading, Modal, showModal } from "src/components";
import { useCertificate } from "src/hooks";
import { T } from "src/locale";
import { showObjectSuccess } from "src/notifications";

const showRenewCertificateModal = (id) => {
	showModal(RenewCertificateModal, { id });
};

const RenewCertificateModal = ({ id, close, remove }) => {
	const { data, isPending, error } = useCertificate(id);
	const [errorMsg, setErrorMsg] = useState(null);
	const [isFresh, setIsFresh] = useState(true);
	const [isSubmitting, setIsSubmitting] = useState(false);

	useEffect(() => {
		if (!data || !isFresh) return;
		setIsFresh(false);
		setIsSubmitting(true);

		void (async () => {
			try {
				await renewCertificate(id);
				showObjectSuccess("certificate", "renewed");
				remove();
			} catch (err) {
				if (err.payload?.error?.output) {
					setErrorMsg(<CodeBlock code={err.payload.error.output} />);
				} else {
					setErrorMsg(<T id={err.message} />);
				}
			} finally {
				setIsSubmitting(false);
			}
		})();
	}, [id, data, isFresh, remove]);

	return (
		<Modal backdrop="static" locked={isSubmitting}>
			<Modal.Header>
				<T id="certificate.renew" />
			</Modal.Header>
			<div className="modal-body">
				{errorMsg && <Alert variant="danger">{errorMsg}</Alert>}
				{isPending && <Loading noLogo />}
				{error && (
					<Alert variant="danger" className="m-3">
						{error?.message}
					</Alert>
				)}
				{isSubmitting && (
					<p className="text-center mt-3">
						<T id="please-wait" />
					</p>
				)}
			</div>
			<div className="modal-footer">
				<Button onClick={close} disabled={isSubmitting}>
					<T id="action.close" />
				</Button>
			</div>
		</Modal>
	);
};

export { showRenewCertificateModal };
