import { ErrorMessage, Field, Form, Formik } from "formik";
import { useState } from "react";
import { createStream, updateStream } from "src/api/backend";
import {
	Alert,
	Button,
	CodeBlock,
	GroupField,
	Loading,
	Modal,
	NginxConfigField,
	NotesField,
	SSLCertificateField,
	SSLOptionsFields,
	showModal,
	UpstreamHostInput,
} from "src/components";
import { useGroupSuggestions, useStream, useStreams, useUser } from "src/hooks";
import { intl, T } from "src/locale";
import { hasPermission } from "src/modules/Permissions";
import { showTabOfInvalid, validateAdminTarget, validateString } from "src/modules/Validations";
import { showObjectSuccess } from "src/notifications";

const showStreamModal = (id, isClone) => {
	showModal(StreamModal, { id, isClone });
};

const udpOnlyValues = ({
	npmplusReuseKey,
	npmplusDnsProvider,
	npmplusDnsProviderCredentials,
	npmplusPropagationSeconds,
	...values
}) => ({
	...values,
	udpForwarding: true,
	...(values.npmplusProxyProtocolForwarding === 1 && { npmplusProxyProtocolForwarding: 2 }),
	npmplusProxyTls: false,
	certificateId: null,
	npmplusMtlsCertificateId: null,
	npmplusMtlsVerifyClientOptional: false,
});

const StreamModal = ({ id, isClone, remove, close, formRef }) => {
	const { data, isPending, error } = useStream(id);
	const { data: allStreams } = useStreams();
	const suggestions = useGroupSuggestions(allStreams);
	const { data: currentUser } = useUser("me");
	const canManage = hasPermission("streams", "manage", currentUser?.permissions, currentUser?.npmplusIsAdmin);
	const [errorMsg, setErrorMsg] = useState(null);

	const onSubmit = async (values, { setFieldValue }) => {
		setErrorMsg(null);

		const payload = {
			id: id === "new" || isClone ? undefined : id,
			...values,
			domainNames: values.certificateId === "new" ? values.domainNames : undefined,
		};

		try {
			await (payload.id ? updateStream(payload) : createStream(payload));
			showObjectSuccess("stream", "saved");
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
				<T id={id !== "new" && !isClone ? "object.edit" : "object.add"} tData={{ object: "stream" }} />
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
						incomingPort: data?.incomingPort,
						forwardingHost: data?.forwardingHost,
						forwardingPort: data?.forwardingPort,
						tcpForwarding: data?.tcpForwarding,
						udpForwarding: data?.udpForwarding,
						npmplusProxyProtocolForwarding: data?.npmplusProxyProtocolForwarding,
						npmplusProxyTls: data?.npmplusProxyTls,
						certificateId: data?.certificateId,
						npmplusAdvancedConfig:
							isClone && !currentUser?.npmplusIsAdmin ? "" : data?.npmplusAdvancedConfig,
						npmplusGroup: data?.npmplusGroup,
						npmplusNotes: data?.npmplusNotes,
						npmplusMtlsCertificateId: data?.npmplusMtlsCertificateId,
						npmplusMtlsVerifyClientOptional: data?.npmplusMtlsVerifyClientOptional,
						npmplusName: data?.npmplusName,
					}}
					onSubmit={onSubmit}
				>
					{({ values, setFieldValue, setValues }) => (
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
												<a
													href="#tab-ssl"
													className={`nav-link ${values.udpForwarding ? "disabled" : ""}`}
													data-bs-toggle={values.udpForwarding ? undefined : "tab"}
												>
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
													{values?.npmplusAdvancedConfig?.trim() ? "*" : ""}
												</a>
											</li>
										</ul>
									</div>
									<div className="card-body">
										<fieldset className="tab-content" disabled={!canManage}>
											<div className="tab-pane active show" id="tab-details">
												<Field
													name="incomingPort"
													validate={(value) => validateString(value, 1, 11)}
												>
													{({ field, meta }) => (
														<div className="mb-3">
															<label className="form-label" htmlFor="incomingPort">
																<T id="stream.incoming-port" />
															</label>
															<input
																id="incomingPort"
																type="text"
																minLength={1}
																maxLength={11}
																pattern="[0-9]{1,5}(-[0-9]{1,5})?"
																className={`form-control ${meta.touched && meta.error ? "is-invalid" : ""}`}
																required
																placeholder={intl.formatMessage(
																	{ id: "example" },
																	{ value: "8080" },
																)}
																{...field}
															/>

															<ErrorMessage
																name="incomingPort"
																component="div"
																className="invalid-feedback"
															/>
														</div>
													)}
												</Field>
												<Field name="npmplusName">
													{({ field }) => (
														<div className="mb-3">
															<label className="form-label" htmlFor="npmplusName">
																<T id="stream.name" />
															</label>
															<input
																id="npmplusName"
																type="text"
																maxLength={255}
																className="form-control"
																placeholder={intl.formatMessage({
																	id: "stream.name.placeholder",
																})}
																{...field}
															/>
														</div>
													)}
												</Field>
												<div className="row">
													<div className="col-md-8">
														<Field
															name="forwardingHost"
															validate={(value) =>
																validateString(value, 1, 253) ||
																validateAdminTarget(
																	value,
																	currentUser?.npmplusIsAdmin,
																	isClone ? undefined : data?.forwardingHost,
																)
															}
														>
															{({ field, meta }) => (
																<div className="mb-3">
																	<label
																		className="form-label"
																		htmlFor="forwardingHost"
																	>
																		<T id="stream.forward-host" />
																	</label>
																	<UpstreamHostInput
																		type="stream"
																		field={field}
																		setValue={(value) =>
																			setFieldValue("forwardingHost", value)
																		}
																		id="forwardingHost"
																		className={`form-control ${meta.touched && meta.error ? "is-invalid" : ""}`}
																		required
																		pattern="\S+"
																		placeholder={intl.formatMessage({
																			id: "stream.forward-host.placeholder",
																		})}
																	/>

																	<ErrorMessage
																		name="forwardingHost"
																		component="div"
																		className="invalid-feedback"
																	/>
																</div>
															)}
														</Field>
													</div>
													<div className="col-md-4">
														<Field name="forwardingPort">
															{({ field }) => (
																<div className="mb-3">
																	<label
																		className="form-label"
																		htmlFor="forwardingPort"
																	>
																		<T id="host.forward-port" />
																	</label>
																	<input
																		id="forwardingPort"
																		type="text"
																		maxLength={12}
																		pattern="[0-9]{0,5}|\$server_port"
																		className="form-control"
																		placeholder={intl.formatMessage(
																			{ id: "example" },
																			{ value: "8081" },
																		)}
																		disabled={
																			values.forwardingHost.startsWith("cu_") ||
																			values.forwardingHost.startsWith("up_")
																		}
																		{...field}
																	/>
																</div>
															)}
														</Field>
													</div>
												</div>
												<div className="my-3">
													<h3 className="py-2">
														<T id="host.flags.protocols" />
													</h3>
													<div className="divide-y">
														<div>
															<label
																className="row cursor-pointer"
																htmlFor="tcpForwarding"
															>
																<span className="col">
																	<T id="streams.tcp" />
																</span>
																<span className="col-auto">
																	<Field name="tcpForwarding" type="checkbox">
																		{({ field }) => (
																			<span className="form-check form-check-single form-switch">
																				<input
																					{...field}
																					id="tcpForwarding"
																					className="form-check-input"
																					type="checkbox"
																					onChange={(e) => {
																						if (e.target.checked) {
																							field.onChange(e);
																						} else {
																							setValues({
																								...udpOnlyValues(
																									values,
																								),
																								tcpForwarding: false,
																							});
																						}
																					}}
																				/>
																			</span>
																		)}
																	</Field>
																</span>
															</label>
														</div>
														<div>
															<label
																className="row cursor-pointer"
																htmlFor="udpForwarding"
															>
																<span className="col">
																	<T id="streams.udp" />
																</span>
																<span className="col-auto">
																	<Field name="udpForwarding" type="checkbox">
																		{({ field }) => (
																			<span className="form-check form-check-single form-switch">
																				<input
																					{...field}
																					id="udpForwarding"
																					className="form-check-input"
																					type="checkbox"
																					onChange={(e) => {
																						if (e.target.checked) {
																							setValues(
																								udpOnlyValues(values),
																							);
																						} else {
																							setValues({
																								...values,
																								udpForwarding: false,
																								tcpForwarding: true,
																							});
																						}
																					}}
																				/>
																			</span>
																		)}
																	</Field>
																</span>
															</label>
														</div>
														<div>
															<label
																className="row cursor-pointer"
																htmlFor="npmplusProxyTls"
															>
																<span className="col">
																	<T id="streams.tls" />
																</span>
																<span className="col-auto">
																	<Field name="npmplusProxyTls" type="checkbox">
																		{({ field }) => (
																			<span className="form-check form-check-single form-switch">
																				<input
																					{...field}
																					id="npmplusProxyTls"
																					className="form-check-input"
																					type="checkbox"
																					disabled={values.udpForwarding}
																				/>
																			</span>
																		)}
																	</Field>
																</span>
															</label>
														</div>
														<div>
															<label
																className="row cursor-pointer"
																htmlFor="npmplusProxyProtocolForwarding"
															>
																<span className="col">
																	<T id="streams.pp" />
																</span>
																<span className="col-auto">
																	<Field name="npmplusProxyProtocolForwarding">
																		{({ field }) => (
																			<select
																				id="npmplusProxyProtocolForwarding"
																				className="form-select w-auto"
																				required
																				{...field}
																				onChange={(e) =>
																					setFieldValue(
																						field.name,
																						Number(e.target.value),
																					)
																				}
																			>
																				<option value={0}>
																					{intl.formatMessage({
																						id: "streams.pp.off",
																					})}
																				</option>
																				{values.tcpForwarding &&
																				!values.udpForwarding ? (
																					<option value={1}>
																						{intl.formatMessage({
																							id: "streams.pp.v1",
																						})}
																					</option>
																				) : null}
																				<option value={2}>
																					{intl.formatMessage({
																						id: "streams.pp.v2",
																					})}
																				</option>
																			</select>
																		)}
																	</Field>
																</span>
															</label>
														</div>
													</div>
												</div>
											</div>
											<div className="tab-pane" id="tab-ssl">
												<SSLCertificateField
													disabled={!canManage}
													name="certificateId"
													label="ssl-certificate"
													allowNew
													forHttp={false}
												/>

												<SSLOptionsFields color="bg-blue" forHttp={false} />
											</div>
											<div className="tab-pane" id="tab-notes">
												<NotesField />
											</div>
											<div className="tab-pane" id="tab-advanced">
												<NginxConfigField
													name="npmplusAdvancedConfig"
													id="npmplusAdvancedConfig"
												/>

												<div className="row mt-3">
													<div className="col-md-12 mb-3">
														<GroupField
															labelId="stream.group"
															datalistId="group-suggestions-stream"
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
									<Button type="submit" actionType="primary" className="ms-auto">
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

export { showStreamModal };
