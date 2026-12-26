import { decamelizeKeys } from "src/api/backend/caseConvert";
import { Button, CodeBlock, EventFormatter, GravatarFormatter, Modal, showModal } from "src/components";
import { T } from "src/locale";

const showEventDetailsModal = (data) => {
	showModal(EventDetailsModal, { data });
};

const EventDetailsModal = ({ data, close }) => (
	<Modal>
		<Modal.Header>
			<T id="action.view-details" />
		</Modal.Header>
		<div className="modal-body">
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
		</div>
		<div className="modal-footer">
			<Button onClick={close}>
				<T id="action.close" />
			</Button>
		</div>
	</Modal>
);

export { showEventDetailsModal };
