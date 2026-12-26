import { Alert, Button, Modal, showModal } from "src/components";
import { useReachability } from "src/hooks";
import { T } from "src/locale";

const showReachabilityModal = (domains) => {
	showModal(ReachabilityModal, { domains });
};

const ReachabilityModal = ({ close, domains }) => {
	const { data: testResults, isPending, error } = useReachability(domains);

	const parseTestResults = () => (
		<>
			{testResults.map((testResult) => {
				const { domain, status } = testResult;
				let messageComponent;

				switch (status) {
					case "ok":
						messageComponent = <T id="certificates.http.reachability-ok" />;
						break;
					case "no-host":
						messageComponent = <T id="certificates.http.reachability-not-resolved" />;
						break;
					case "failed":
						messageComponent = <T id="certificates.http.reachability-failed-to-check" />;
						break;
					case "404":
						messageComponent = <T id="certificates.http.reachability-404" />;
						break;
					case "wrong-data":
						messageComponent = <T id="certificates.http.reachability-wrong-data" />;
						break;
					default: {
						const code = status.slice(6);
						messageComponent = <T id="certificates.http.reachability-other" data={{ code }} />;
						break;
					}
				}

				return (
					<p key={domain}>
						<strong>{domain}:</strong> {messageComponent}
					</p>
				);
			})}
		</>
	);

	return (
		<Modal>
			<Modal.Header>
				<T id="certificates.http.test-results" />
			</Modal.Header>
			<div className="modal-body p-0">
				{error && (
					<Alert variant="danger">
						<T id={error.message} />
					</Alert>
				)}
				<div className="card m-0 border-0">
					{testResults ? (
						<div className="card-footer">{parseTestResults()}</div>
					) : (
						isPending && (
							<div className="card-footer">
								<div className="spinner-border" />
							</div>
						)
					)}
				</div>
			</div>
			<div className="modal-footer">
				<Button onClick={close}>
					<T id="action.close" />
				</Button>
			</div>
		</Modal>
	);
};

export { showReachabilityModal };
