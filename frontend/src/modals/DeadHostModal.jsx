import { Form, Formik } from "formik";
import { useState } from "react";
import { createDeadHost, updateDeadHost } from "src/api/backend";
import {
	Alert,
	Button,
	CodeBlock,
	DomainNamesField,
	GroupField,
	Loading,
	Modal,
	NginxConfigField,
	NotesField,
	SSLCertificateField,
	SSLOptionsFields,
	showModal,
} from "src/components";
import { useDeadHost, useDeadHosts, useGroupSuggestions, useUser } from "src/hooks";
import { T } from "src/locale";
import { hasPermission } from "src/modules/Permissions";
import { showTabOfInvalid } from "src/modules/Validations";
import { showObjectSuccess } from "src/notifications";

const showDeadHostModal = (id, isClone) => {
	showModal(DeadHostModal, { id, isClone });
};

const DeadHostModal = ({ id, isClone, remove, close, formRef }) => {
	const { data, isPending, error } = useDeadHost(id);
	const { data: allDeadHosts } = useDeadHosts();
	const suggestions = useGroupSuggestions(allDeadHosts);
	const { data: currentUser } = useUser("me");
	const canManage = hasPermission("deadHosts", "manage", currentUser?.permissions, currentUser?.npmplusIsAdmin);
	const [errorMsg, setErrorMsg] = useState(null);

	const onSubmit = async (values, { setFieldValue }) => {
		setErrorMsg(null);

		const payload = {
			id: id === "new" || isClone ? undefined : id,
			...values,
		};

		try {
			await (payload.id ? updateDeadHost(payload) : createDeadHost(payload));
			showObjectSuccess("dead-host", "saved");
			remove();
		} catch (err) {
			if (err.payload?.error?.certificate_id) {
				setFieldValue("certificateId", err.payload.error.certificate_id);
			}
			if (err.payload?.error?.output) {
				setErrorMsg(<CodeBlock code={err.payload.error.output} />);
			} else {
				setErrorMsg(<T id={err.message} />);
			}
		}
	};

	return (
		<Modal backdrop={canManage && "static"}>
			<Modal.Header>
				<T id={id !== "new" && !isClone ? "object.edit" : "object.add"} tData={{ object: "dead-host" }} />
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
						domainNames: isClone ? [] : data?.domainNames,
						certificateId: data?.certificateId,
						sslForced: data?.sslForced,
						advancedConfig: isClone && !currentUser?.npmplusIsAdmin ? "" : data?.advancedConfig,
						npmplusHttp3Support: data?.npmplusHttp3Support,
						hstsEnabled: data?.hstsEnabled,
						hstsSubdomains: data?.hstsSubdomains,
						npmplusGroup: data?.npmplusGroup,
						npmplusNotes: data?.npmplusNotes,
						npmplusMtlsCertificateId: data?.npmplusMtlsCertificateId,
						npmplusMtlsVerifyClientOptional: data?.npmplusMtlsVerifyClientOptional,
					}}
					onSubmit={onSubmit}
				>
					{({ values }) => (
						<Form onInvalid={showTabOfInvalid}>
							<div className="modal-body p-0">
								{errorMsg && (
									<Alert variant="danger" onClose={() => setErrorMsg(null)}>
										{errorMsg}
									</Alert>
								)}
								<div className="card m-0 border-0">
									<div className="card-header">
										<ul className="nav nav-tabs card-header-tabs" data-bs-toggle="tabs">
											<li className="nav-item">
												<a href="#tab-details" className="nav-link active" data-bs-toggle="tab">
													<T id="column.details" />
												</a>
											</li>
											<li className="nav-item">
												<a href="#tab-ssl" className="nav-link" data-bs-toggle="tab">
													<T id="column.ssl" />
												</a>
											</li>
											<li className="nav-item">
												<a href="#tab-notes" className="nav-link" data-bs-toggle="tab">
													<T id="notes" />
													{values?.npmplusNotes?.trim() ? "*" : ""}
												</a>
											</li>
											<li className="nav-item ms-auto">
												<a href="#tab-advanced" className="nav-link" data-bs-toggle="tab">
													<T id="domains.advanced" />
													{values?.advancedConfig?.trim() ? "*" : ""}
												</a>
											</li>
										</ul>
									</div>
									<div className="card-body">
										<fieldset className="tab-content" disabled={!canManage}>
											<div className="tab-pane active show" id="tab-details">
												<DomainNamesField
													disabled={!canManage}
													isWildcardPermitted={
														values.certificateId !== "new" || values.npmplusDnsProvider
													}
													dnsProviderWildcardSupported
													forCertificate={values.certificateId === "new"}
												/>
											</div>
											<div className="tab-pane" id="tab-ssl">
												<SSLCertificateField
													disabled={!canManage}
													name="certificateId"
													label="ssl-certificate"
													allowNew
												/>

												<SSLOptionsFields color="bg-red" />
											</div>
											<div className="tab-pane" id="tab-notes">
												<NotesField />
											</div>
											<div className="tab-pane" id="tab-advanced">
												<NginxConfigField />
												<div className="row mt-3">
													<div className="col-md-12 mb-3">
														<GroupField
															labelId="dead-host.group"
															datalistId="group-suggestions-dead"
															suggestions={suggestions}
														/>
													</div>
												</div>
											</div>
										</fieldset>
									</div>
								</div>
							</div>
							<div className="modal-footer">
								<Button onClick={close}>
									<T id={canManage ? "cancel" : "action.close"} />
								</Button>
								{canManage && (
									<Button type="submit" color="red" className="ms-auto">
										<T id="save" />
									</Button>
								)}
							</div>
						</Form>
					)}
				</Formik>
			)}
		</Modal>
	);
};

export { showDeadHostModal };
