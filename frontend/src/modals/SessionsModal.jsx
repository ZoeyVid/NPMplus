import { IconTrash } from "@tabler/icons-react";
import { Alert } from "react-bootstrap";
import Modal from "react-bootstrap/Modal";
import { deleteSession } from "src/api/backend";
import { ActionButton, Button, Loading } from "src/components";
import { useSessions } from "src/hooks";
import { formatDateTime, T } from "src/locale";
import { showDeleteConfirmModal } from "src/modals/DeleteConfirmModal";
import EasyModal from "src/modules/easyModal";
import { showObjectSuccess } from "src/notifications";

const showSessionsModal = (id) => {
	EasyModal.show(SessionsModal, { id });
};

const SessionsModal = EasyModal.create(({ id, visible, remove }) => {
	const { data, isPending, error } = useSessions(id);

	return (
		<Modal show={visible} onHide={remove} size="lg" scrollable>
			<Modal.Header closeButton>
				<Modal.Title>
					<T id="user.sessions" />
				</Modal.Title>
			</Modal.Header>
			<Modal.Body>
				{error && <Alert variant="danger">{error.message}</Alert>}
				{isPending && <Loading noLogo />}
				{data?.length === 0 && (
					<p className="text-secondary mb-0">
						<T id="sessions.empty" />
					</p>
				)}
				{data?.length > 0 && (
					<div className="list-group list-group-flush">
						{data.map((session) => (
							<div key={session.id} className="list-group-item px-0">
								<div className="row align-items-center">
									<div className="col min-w-0">
										<div className="text-truncate" title={session.userAgent}>
											{session.userAgent || "-"}
										</div>
										<div className="text-secondary small">
											{session.ip} &middot;{" "}
											{session.method === "oidc" ? "OIDC" : <T id="password" />}
											{session.current && (
												<span className="badge bg-green-lt ms-2">
													<T id="session.current" />
												</span>
											)}
										</div>
										<div className="text-secondary small">
											<T id="session.login" data={{ date: formatDateTime(session.createdOn) }} />{" "}
											&middot;{" "}
											<T
												id="session.last-renewed"
												data={{ date: formatDateTime(session.modifiedOn) }}
											/>{" "}
											&middot;{" "}
											<T id="expires.on" data={{ date: formatDateTime(session.expiresOn) }} />
										</div>
									</div>
									{!session.current && (
										<div className="col-auto">
											<ActionButton
												icon={IconTrash}
												label="session.revoke"
												onClick={() => {
													showDeleteConfirmModal({
														stacked: true,
														tTitle: "session.revoke",
														children: <T id="session.revoke.content" />,
														subject: session.userAgent,
														details: (
															<>
																<T
																	id="session.login"
																	data={{ date: formatDateTime(session.createdOn) }}
																/>{" "}
																&middot;{" "}
																<T
																	id="expires.on"
																	data={{ date: formatDateTime(session.expiresOn) }}
																/>
															</>
														),
														onConfirm: async () => {
															await deleteSession(id, session.id);
															showObjectSuccess("user", "updated");
														},
													});
												}}
											/>
										</div>
									)}
								</div>
							</div>
						))}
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

export { showSessionsModal };
