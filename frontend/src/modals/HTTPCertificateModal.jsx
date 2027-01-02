import { IconAlertTriangle } from "@tabler/icons-react";
import cn from "clsx";
import { Field, Form, Formik } from "formik";
import { useState } from "react";
import { createCertificate, testHttpCertificate, updateCertificate } from "src/api/backend";
import { Alert, Button, CodeBlock, DomainNamesField, Loading, Modal, showModal } from "src/components";
import { useCertificate, useUser } from "src/hooks";
import { T } from "src/locale";
import { hasPermission } from "src/modules/Permissions";
import { showObjectSuccess } from "src/notifications";

const showHTTPCertificateModal = (id) => {
	showModal(HTTPCertificateModal, { id });
};

const HTTPCertificateModal = ({ id, remove, close, formRef }) => {
	const { data, isPending, error } = useCertificate(id);
	const { data: currentUser } = useUser("me");
	const canManage = hasPermission("certificates", "manage", currentUser?.permissions, currentUser?.npmplusIsAdmin);
	const [errorMsg, setErrorMsg] = useState(null);
	const [isTesting, setIsTesting] = useState(false);
	const [testResults, setTestResults] = useState(null);

	const onSubmit = async (values) => {
		setErrorMsg(null);

		const payload = {
			id: id === "new" ? undefined : id,
			provider: id === "new" ? "acme" : undefined,
			...values,
		};

		try {
			await (payload.id ? updateCertificate(payload) : createCertificate(payload));
			showObjectSuccess("certificate", "saved");
			remove();
		} catch (err) {
			if (err.payload?.error?.output) {
				setErrorMsg(<CodeBlock code={err.payload.error.output} />);
			} else {
				setErrorMsg(<T id={err.message} />);
			}
		}
	};

	const handleTest = async (domains) => {
		setIsTesting(true);
		setErrorMsg(null);
		setTestResults(null);
		try {
			const result = await testHttpCertificate(domains);
			setTestResults(result);
		} catch (err) {
			setErrorMsg(<T id={err.message} />);
		}
		setIsTesting(false);
	};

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
		<Modal backdrop={canManage && "static"} locked={isTesting}>
			<Modal.Header>
				<T id={id !== "new" ? "object.edit" : "object.add"} tData={{ object: "acme-via-http" }} />
			</Modal.Header>
			{error && (
				<Alert variant="danger" className="m-3">
					{error?.message}
				</Alert>
			)}
			{isPending && <Loading noLogo />}
			{data && (
				<Formik
					innerRef={formRef}
					initialValues={{
						domainNames: data.domainNames,
						npmplusReuseKey: data.npmplusReuseKey,
					}}
					onSubmit={onSubmit}
				>
					{({ values, dirty }) => (
						<Form>
							<div className="modal-body p-0">
								{errorMsg && (
									<Alert variant="danger" onClose={() => setErrorMsg(null)}>
										{errorMsg}
									</Alert>
								)}
								<div className="card m-0 border-0">
									<fieldset className="card-body" disabled={!canManage}>
										<p className="text-warning">
											<IconAlertTriangle size={16} className="me-1" />
											<T id="certificates.http.warning" />
										</p>
										<DomainNamesField
											disabled={!canManage}
											forCertificate
											onChange={() => setTestResults(null)}
										/>

										<div className="row">
											<div className="col-6">
												<Field name="npmplusReuseKey" type="checkbox">
													{({ field }) => (
														<label className="form-check form-switch mt-1">
															<input
																{...field}
																type="checkbox"
																className={cn("form-check-input", {
																	"bg-cyan": field.checked,
																})}
															/>

															<span className="form-check-label">
																<T id="domains.reuse-key" />
															</span>
														</label>
													)}
												</Field>
											</div>
										</div>
									</fieldset>
									{testResults ? (
										<div className="card-footer">
											<h5>
												<T id="certificates.http.test-results" />
											</h5>
											{parseTestResults()}
										</div>
									) : null}
								</div>
							</div>
							<div className="modal-footer">
								<Button onClick={close} disabled={isTesting}>
									<T id={canManage ? "cancel" : "action.close"} />
								</Button>
								{canManage && (
									<div className="ms-auto">
										{values.domainNames.length <= 25 && (
											<Button
												type="button"
												actionType="secondary"
												className="me-3"
												isSubmitting={isTesting}
												disabled={values.domainNames.length === 0}
												onClick={() => handleTest(values.domainNames)}
											>
												<T id="test" />
											</Button>
										)}
										<Button type="submit" color="pink" disabled={isTesting}>
											<T
												id={
													id !== "new" && (dirty || Date.parse(data.expiresOn) < Date.now())
														? "save-and-renew"
														: "save"
												}
											/>
										</Button>
									</div>
								)}
							</div>
						</Form>
					)}
				</Formik>
			)}
		</Modal>
	);
};

export { showHTTPCertificateModal };
