import { decamelizeKeys } from "src/api/backend/caseConvert";
import { Alert, Button, CodeBlock, EventFormatter, GravatarFormatter, Loading, Modal, showModal } from "src/components";
import { useAuditLog } from "src/hooks";
import { T } from "src/locale";

const showEventDetailsModal = (id) => {
	showModal(EventDetailsModal, { id });
};

const EventDetailsModal = ({ id, close }) => {
	const { data, isPending, error } = useAuditLog(id);

	return (
		<Modal>
			<Modal.Header>
				<T id="action.view-details" />
			</Modal.Header>
			<div className="modal-body">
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
			</div>
			<div className="modal-footer">
				<Button onClick={close}>
					<T id="action.close" />
				</Button>
			</div>
		</Modal>
	);
};

export { showEventDetailsModal };
