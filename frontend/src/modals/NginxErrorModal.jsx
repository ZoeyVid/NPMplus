import { Button, CodeBlock, Modal, showModal } from "src/components";
import { T } from "src/locale";

const showNginxErrorModal = (nginxErr) => {
	showModal(NginxErrorModal, { nginxErr });
};

const NginxErrorModal = ({ nginxErr, close }) => (
	<Modal>
		<Modal.Header>
			<T id="offline" />
		</Modal.Header>
		<div className="modal-body">
			<CodeBlock code={nginxErr} />
		</div>
		<div className="modal-footer">
			<Button onClick={close}>
				<T id="action.close" />
			</Button>
		</div>
	</Modal>
);

export { showNginxErrorModal };
