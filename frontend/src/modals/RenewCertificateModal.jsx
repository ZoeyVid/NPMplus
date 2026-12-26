import { renewCertificate } from "src/api/backend";
import { Alert, Button, CodeBlock, Modal, showModal } from "src/components";
import { T } from "src/locale";
import { showObjectSuccess } from "src/notifications";

const showRenewCertificateModal = async (id) => {
	const remove = showModal(RenewCertificateModal);
	try {
		await renewCertificate(id);
		showObjectSuccess("certificate", "renewed");
	} catch (error) {
		showModal(RenewCertificateModal, { error });
	} finally {
		remove();
	}
};

const RenewCertificateModal = ({ error, close }) => (
	<Modal backdrop="static" locked={!error}>
		<Modal.Header>
			<T id="certificate.renew" />
		</Modal.Header>
		<div className="modal-body">
			{error ? (
				<Alert variant="danger">
					{error.payload?.error?.output ? (
						<CodeBlock code={error.payload.error.output} />
					) : (
						<T id={error.message} />
					)}
				</Alert>
			) : (
				<p className="text-center mt-3">
					<T id="please-wait" />
				</p>
			)}
		</div>
		<div className="modal-footer">
			<Button onClick={close} disabled={!error}>
				<T id="action.close" />
			</Button>
		</div>
	</Modal>
);

export { showRenewCertificateModal };
