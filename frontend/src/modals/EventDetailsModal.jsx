import { Alert } from "react-bootstrap";
import Modal from "react-bootstrap/Modal";
import { decamelizeKeys } from "src/api/backend/caseConvert";
import { Button, CodeBlock, EventFormatter, GravatarFormatter, Loading } from "src/components";
import { useAuditLog } from "src/hooks";
import { T } from "src/locale";
import EasyModal from "src/modules/easyModal";

const showEventDetailsModal = (id) => {
	EasyModal.show(EventDetailsModal, { id });
};

const EventDetailsModal = EasyModal.create(({ id, visible, remove }) => {
	const { data, isPending, error } = useAuditLog(id);

	return (
		<Modal show={visible} onHide={remove}>
			<Modal.Header closeButton>
				<Modal.Title>
					<T id="action.view-details" />
				</Modal.Title>
			</Modal.Header>
			<Modal.Body>
				{error && <Alert variant="danger">{error?.message}</Alert>}
				{isPending && <Loading noLogo />}
				{data && (
					<div className="row">
						<div className="col-md-2">
							<GravatarFormatter url={data.user?.avatar} />
						</div>
						<div className="col-md-10">
							<EventFormatter row={data} />
						</div>
						<hr className="mt-4 mb-3" />
						<label className="mb-3 d-block">
							<span className="form-label small text-secondary">
								<T id="audit-log.ip" />
							</span>
							<input type="text" className="form-control" value={data.npmplusIp || "-"} readOnly />
						</label>
						<label className="mb-3 d-block">
							<span className="form-label small text-secondary">
								<T id="audit-log.user-agent" />
							</span>
							<input type="text" className="form-control" value={data.npmplusUserAgent || "-"} readOnly />
						</label>
						<CodeBlock code={JSON.stringify(decamelizeKeys(data.meta), null, 2)} />
					</div>
				)}
			</Modal.Body>
			<Modal.Footer>
				<Button onClick={remove}>
					<T id="action.close" />
				</Button>
			</Modal.Footer>
		</Modal>
	);
});

export { showEventDetailsModal };
