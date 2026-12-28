import { IconSettings } from "@tabler/icons-react";
import cn from "clsx";
import { ErrorMessage, Field, Form, Formik } from "formik";
import { useMemo, useState } from "react";
import { createProxyHost, updateProxyHost } from "src/api/backend";
import {
	AccessFields,
	Alert,
	Button,
	CodeBlock,
	createUiLocation,
	DomainNamesField,
	GroupField,
	Loading,
	LocationsFields,
	Modal,
	NginxConfigField,
	NotesField,
	SSLCertificateField,
	SSLOptionsFields,
	showModal,
	UpstreamHostInput,
} from "src/components";
import { useGroupSuggestions, useProxyHost, useProxyHosts, useUser } from "src/hooks";
import { intl, T } from "src/locale";
import { hasPermission } from "src/modules/Permissions";
import { showTabOfInvalid, validateAdminTarget, validateNumber, validateUpstreamUrl } from "src/modules/Validations";
import { showObjectSuccess } from "src/notifications";

const requestBufferingTitle = ({ npmplusDisableCrowdsecAppsec, forwardScheme }) => {
	if (!npmplusDisableCrowdsecAppsec && ["http", "https"].includes(forwardScheme)) {
		return intl.formatMessage({ id: "host.flags.disable-request-buffering.requires-appsec" });
	}
	return null;
};

const ProxyHostModal = ({ id, isClone, remove, close, formRef }) => {
	const { data, isPending, error } = useProxyHost(id);
	const { data: allProxyHosts } = useProxyHosts();
	const suggestions = useGroupSuggestions(allProxyHosts);
	const { data: currentUser } = useUser("me");
	const canManage = hasPermission("proxyHosts", "manage", currentUser?.permissions, currentUser?.npmplusIsAdmin);
	const [errorMsg, setErrorMsg] = useState(null);
	const [advVisible, setAdvVisible] = useState(false);

	const stripAdminConfig = isClone && !currentUser?.npmplusIsAdmin;
	const initialValues = useMemo(
		() => ({
			// Details tab
			domainNames: isClone ? [] : data?.domainNames,
			forwardScheme: data?.forwardScheme,
			forwardHost: data?.forwardHost,
			forwardPort: String(data?.forwardPort || ""),
			npmplusAccessListIds: data?.accessLists.map((accessList) => accessList.id),
			npmplusAccessListType: data?.npmplusAccessListType,
			// Locations tab
			locations: data?.locations.map(({ id: locationId, proxyHostId, accessLists, ...location }) =>
				createUiLocation({
					...location,
					forwardPort: location.forwardPort || "",
					npmplusLocationConfig: stripAdminConfig ? "" : location.npmplusLocationConfig,
					npmplusAccessListIds: accessLists.map((accessList) => accessList.id),
				}),
			),
			// SSL tab
			certificateId: data?.certificateId,
			sslForced: data?.sslForced,
			npmplusHttp3Support: data?.npmplusHttp3Support,
			hstsEnabled: data?.hstsEnabled,
			hstsSubdomains: data?.hstsSubdomains,
			// Advanced tab
			advancedConfig: stripAdminConfig ? "" : data?.advancedConfig,
			npmplusLocationConfig: stripAdminConfig ? "" : data?.npmplusLocationConfig,
			npmplusGroup: data?.npmplusGroup,
			npmplusNotes: data?.npmplusNotes,
			npmplusMtlsCertificateId: data?.npmplusMtlsCertificateId,
			npmplusMtlsVerifyClientOptional: data?.npmplusMtlsVerifyClientOptional,
			npmplusMtlsBypassAuthRequest: data?.npmplusMtlsBypassAuthRequest,
			npmplusNoindex: data?.npmplusNoindex,
			npmplusDisableCrowdsecAppsec: data?.npmplusDisableCrowdsecAppsec,
			npmplusProxyResponseBuffering: data?.npmplusProxyResponseBuffering,
			npmplusDisableProxyRequestBuffering: data?.npmplusDisableProxyRequestBuffering,
			npmplusUpstreamCompression: data?.npmplusUpstreamCompression,
			npmplusFancyindex: data?.npmplusFancyindex,
			npmplusXFrameOptions: data?.npmplusXFrameOptions,
			npmplusAuthRequest: data?.npmplusAuthRequest,
			npmplusAuthRequestUpstream: data?.npmplusAuthRequestUpstream,
		}),
		[data, isClone, stripAdminConfig],
	);

	const onSubmit = async (values, { setFieldValue }) => {
		setErrorMsg(null);

		// Set the unrestricted acls here (remove any data in their acl lists)
		const globalType = values.npmplusAccessListType;
		let globalAclIds = values.npmplusAccessListIds;
		if (globalType === "public") {
			globalAclIds = [];
		}

		const payload = {
			id: id === "new" || isClone ? undefined : id,
			...values,
			npmplusAccessListIds: globalAclIds,
			forwardPort: values.forwardPort || null,
			locations: values.locations
				.filter((location) => location.path.trim())
				.map(({ uiKey, ...location }) => ({
					...location,
					forwardPort: location.forwardPort || null,
					npmplusAccessListIds:
						location.npmplusAccessListType === "custom" ? location.npmplusAccessListIds : [],
				})),
		};

		try {
			await (payload.id ? updateProxyHost(payload) : createProxyHost(payload));
			showObjectSuccess("proxy-host", "saved");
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
				<T id={id !== "new" && !isClone ? "object.edit" : "object.add"} tData={{ object: "proxy-host" }} />
			</Modal.Header>
			{error && (
				<Alert variant="danger" className="m-3">
					{error?.message}
				</Alert>
			)}
			{isPending && <Loading noLogo />}
			{data && (
				<Formik innerRef={formRef} initialValues={initialValues} onSubmit={onSubmit}>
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
												<a href="#tab-locations" className="nav-link" data-bs-toggle="tab">
													{<T id="column.custom-locations" />}
													{values?.locations?.length > 0 ? "*" : ""}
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
										<div className="tab-content">
											<fieldset
												className="tab-pane active show"
												id="tab-details"
												disabled={!canManage}
											>
												<DomainNamesField
													disabled={!canManage}
													isWildcardPermitted={
														values.certificateId !== "new" || values.npmplusDnsProvider
													}
													dnsProviderWildcardSupported
													forCertificate={values.certificateId === "new"}
												/>
												<div className="row">
													<div className="col-md-3">
														<Field name="forwardScheme">
															{({ field, form }) => (
																<div className="mb-3">
																	<label
																		className="form-label"
																		htmlFor="forwardScheme"
																	>
																		<T id="host.forward-scheme" />
																	</label>
																	<select
																		id="forwardScheme"
																		className="form-select"
																		required
																		{...field}
																		onChange={(e) => {
																			field.onChange(e);
																			const scheme = e.target.value;
																			if (scheme === "empty") return;
																			if (!["http", "https"].includes(scheme)) {
																				form.setFieldValue(
																					"npmplusDisableProxyRequestBuffering",
																					false,
																				);
																				form.setFieldValue(
																					"npmplusProxyResponseBuffering",
																					"on_auto",
																				);
																			}
																			if (scheme === "path") {
																				form.setFieldValue(
																					"npmplusUpstreamCompression",
																					false,
																				);
																			} else {
																				form.setFieldValue(
																					"npmplusFancyindex",
																					false,
																				);
																			}
																		}}
																	>
																		<option value="http">http://</option>
																		<option value="https">https://</option>
																		{(currentUser?.npmplusIsAdmin ||
																			field.value === "path") && (
																			<option value="path">path: </option>
																		)}
																		<option value="empty">empty</option>
																		<option value="grpc">grpc://</option>
																		<option value="grpcs">grpcs://</option>
																	</select>
																</div>
															)}
														</Field>
													</div>
													<div className="col-md-5">
														<Field
															name="forwardHost"
															validate={(value) =>
																validateAdminTarget(
																	value,
																	currentUser?.npmplusIsAdmin,
																	isClone ? undefined : data?.forwardHost,
																	values.forwardScheme,
																)
															}
														>
															{({ field, form, meta }) => (
																<div className="mb-3">
																	<label className="form-label" htmlFor="forwardHost">
																		<T id="proxy-host.forward-host-path" />
																	</label>
																	<UpstreamHostInput
																		type="proxy"
																		withPath
																		enabled={form.values.forwardScheme !== "path"}
																		field={field}
																		setValue={(value) =>
																			form.setFieldValue("forwardHost", value)
																		}
																		id="forwardHost"
																		className={`form-control ${meta.touched && meta.error ? "is-invalid" : ""}`}
																		placeholder="example.com"
																		required={form.values.forwardScheme !== "empty"}
																		pattern="(?=\S{0,255}$)[^\s\/]{0,253}(\/\S*)?"
																		disabled={
																			!currentUser?.npmplusIsAdmin &&
																			form.values.forwardScheme === "path"
																		}
																	/>
																	<ErrorMessage
																		name="forwardHost"
																		component="div"
																		className="invalid-feedback"
																	/>
																</div>
															)}
														</Field>
													</div>
													<div className="col-md">
														<Field
															name="forwardPort"
															validate={(value) => validateNumber(value, 65535)}
														>
															{({ field, form, meta }) => (
																<div className="mb-3">
																	<label className="form-label" htmlFor="forwardPort">
																		<T id="host.forward-port" />
																	</label>
																	<input
																		id="forwardPort"
																		type="text"
																		inputMode="numeric"
																		pattern="[1-9][0-9]*"
																		className={`form-control ${meta.touched && meta.error ? "is-invalid" : ""}`}
																		placeholder={intl.formatMessage(
																			{ id: "example" },
																			{ value: "8081" },
																		)}
																		disabled={
																			form.values.forwardScheme === "path" ||
																			form.values.forwardHost.startsWith("cu_") ||
																			form.values.forwardHost.startsWith("up_")
																		}
																		{...field}
																	/>

																	<ErrorMessage
																		name="forwardPort"
																		component="div"
																		className="invalid-feedback"
																	/>
																</div>
															)}
														</Field>
													</div>
													<div className="col-md-auto text-end">
														<div className="mb-3">
															<div className="form-label invisible">​</div>
															<button
																type="button"
																className="btn p-0"
																title={intl.formatMessage({
																	id: "nginx-config.location.label",
																})}
																onClick={() => setAdvVisible((prev) => !prev)}
															>
																<IconSettings size={20} />
																{values?.npmplusLocationConfig?.trim() ? "*" : ""}
															</button>
														</div>
													</div>
												</div>
												<div className="my-3">
													<h4 className="py-2">
														<T id="options" />
													</h4>
													<div className="divide-y">
														<div>
															<label
																className="row cursor-pointer"
																htmlFor="npmplusNoindex"
															>
																<span className="col">
																	<T id="host.flags.send-noindex" />
																</span>
																<span className="col-auto">
																	<Field name="npmplusNoindex" type="checkbox">
																		{({ field }) => (
																			<span className="form-check form-check-single form-switch">
																				<input
																					{...field}
																					id="npmplusNoindex"
																					className={cn("form-check-input", {
																						"bg-lime": field.checked,
																					})}
																					type="checkbox"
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
																htmlFor="npmplusDisableCrowdsecAppsec"
															>
																<span className="col">
																	<T id="host.flags.disable-crowdsec-appsec" />
																</span>
																<span className="col-auto">
																	<Field
																		name="npmplusDisableCrowdsecAppsec"
																		type="checkbox"
																	>
																		{({ field, form }) => (
																			<span className="form-check form-check-single form-switch">
																				<input
																					{...field}
																					id="npmplusDisableCrowdsecAppsec"
																					className={cn("form-check-input", {
																						"bg-lime": field.checked,
																					})}
																					type="checkbox"
																					onChange={(e) => {
																						field.onChange(e);
																						if (!e.target.checked) {
																							form.setFieldValue(
																								"npmplusDisableProxyRequestBuffering",
																								false,
																							);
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
																htmlFor="npmplusDisableProxyRequestBuffering"
															>
																<span className="col">
																	<T id="host.flags.disable-request-buffering" />
																</span>
																<span className="col-auto">
																	<Field
																		name="npmplusDisableProxyRequestBuffering"
																		type="checkbox"
																	>
																		{({ field, form }) => (
																			<span
																				className="form-check form-check-single form-switch"
																				title={requestBufferingTitle(
																					form.values,
																				)}
																			>
																				<input
																					{...field}
																					id="npmplusDisableProxyRequestBuffering"
																					className={cn("form-check-input", {
																						"bg-lime": field.checked,
																					})}
																					type="checkbox"
																					disabled={
																						!form.values
																							.npmplusDisableCrowdsecAppsec ||
																						!["http", "https"].includes(
																							form.values.forwardScheme,
																						)
																					}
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
																htmlFor="npmplusProxyResponseBuffering"
															>
																<span className="col">
																	<T id="host.flags.response-buffering" />
																</span>
																<span className="col-auto">
																	<Field name="npmplusProxyResponseBuffering">
																		{({ field, form }) => (
																			<select
																				id="npmplusProxyResponseBuffering"
																				className="form-select"
																				required
																				{...field}
																				disabled={
																					form.values.forwardScheme !==
																						"http" &&
																					form.values.forwardScheme !==
																						"https"
																				}
																			>
																				<option value="on_auto">
																					<T id="host.flags.response-buffering.on-auto" />
																				</option>
																				<option value="on_forced">
																					<T id="host.flags.response-buffering.on-forced" />
																				</option>
																				<option value="ram_only_auto">
																					<T id="host.flags.response-buffering.ram-only-auto" />
																				</option>
																				<option value="ram_only_forced">
																					<T id="host.flags.response-buffering.ram-only-forced" />
																				</option>
																				<option value="off_auto">
																					<T id="host.flags.response-buffering.off-auto" />
																				</option>
																				<option value="off_forced">
																					<T id="host.flags.response-buffering.off-forced" />
																				</option>
																			</select>
																		)}
																	</Field>
																</span>
															</label>
														</div>
														<div>
															<label
																className="row cursor-pointer"
																htmlFor="npmplusUpstreamCompression"
															>
																<span className="col">
																	<T id="host.flags.upstream-compression" />
																</span>
																<span className="col-auto">
																	<Field
																		name="npmplusUpstreamCompression"
																		type="checkbox"
																	>
																		{({ field, form }) => (
																			<span className="form-check form-check-single form-switch">
																				<input
																					{...field}
																					id="npmplusUpstreamCompression"
																					className={cn("form-check-input", {
																						"bg-lime": field.checked,
																					})}
																					type="checkbox"
																					disabled={[
																						"path",
																						"empty",
																					].includes(
																						form.values.forwardScheme,
																					)}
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
																htmlFor="npmplusFancyindex"
															>
																<span className="col">
																	<T id="host.flags.fancyindex" />
																</span>
																<span className="col-auto">
																	<Field name="npmplusFancyindex" type="checkbox">
																		{({ field, form }) => (
																			<span className="form-check form-check-single form-switch">
																				<input
																					{...field}
																					id="npmplusFancyindex"
																					className={cn("form-check-input", {
																						"bg-lime": field.checked,
																					})}
																					type="checkbox"
																					disabled={
																						form.values.forwardScheme !==
																						"path"
																					}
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
																htmlFor="npmplusXFrameOptions"
															>
																<span className="col">X-Frame-Options</span>
																<span className="col-auto">
																	<Field name="npmplusXFrameOptions">
																		{({ field }) => (
																			<select
																				id="npmplusXFrameOptions"
																				className="form-select"
																				required
																				{...field}
																			>
																				<option value="SAMEORIGIN">
																					SAMEORIGIN
																				</option>
																				<option value="DENY">DENY</option>
																				<option value="none">none</option>
																				<option value="upstream">
																					upstream
																				</option>
																			</select>
																		)}
																	</Field>
																</span>
															</label>
														</div>
														<div>
															<label
																className="row cursor-pointer"
																htmlFor="npmplusAuthRequest"
															>
																<span className="col">
																	<T id="host.auth-request" />
																</span>
																<span className="col-auto">
																	<Field name="npmplusAuthRequest">
																		{({ field, form }) => (
																			<select
																				id="npmplusAuthRequest"
																				className="form-select"
																				required
																				{...field}
																				onChange={(e) => {
																					field.onChange(e);
																					if (e.target.value === "none") {
																						form.setFieldValue(
																							"npmplusAuthRequestUpstream",
																							"",
																						);
																					}
																				}}
																			>
																				<option value="none">none</option>
																				<option value="anubis">anubis</option>
																				<option value="tinyauth">
																					tinyauth
																				</option>
																				<option value="tinyauth-send-basic-auth">
																					tinyauth-send-basic-auth
																				</option>
																				<option value="oauth2proxy">
																					oauth2proxy
																				</option>
																				<option value="voidauth">
																					voidauth
																				</option>
																				<option value="authelia">
																					authelia (modern)
																				</option>
																				<option value="authentik">
																					authentik
																				</option>
																				<option value="authentik-send-basic-auth">
																					authentik-send-basic-auth
																				</option>
																			</select>
																		)}
																	</Field>
																</span>
															</label>
														</div>
														{values.npmplusAuthRequest !== "none" && (
															<div>
																<label
																	className="row cursor-pointer"
																	htmlFor="npmplusAuthRequestUpstream"
																>
																	<span className="col">
																		<T id="host.auth-request-upstream" />
																	</span>
																	<span className="col-auto">
																		<Field
																			name="npmplusAuthRequestUpstream"
																			validate={(value) =>
																				validateUpstreamUrl(
																					value,
																					values.npmplusAuthRequest,
																				)
																			}
																		>
																			{({ field, meta }) => (
																				<>
																					<input
																						id="npmplusAuthRequestUpstream"
																						type="text"
																						className={`form-control ${meta.touched && meta.error ? "is-invalid" : ""}`}
																						placeholder={intl.formatMessage(
																							{
																								id: "host.auth-request-upstream.placeholder",
																							},
																						)}
																						maxLength={255}
																						pattern="^https?://(([^\s\/:]+|\[[0-9a-fA-F:]+\]):[0-9]+|cu_[^\s\/:]+|up_[0-9]+)$"
																						{...field}
																					/>

																					<ErrorMessage
																						name="npmplusAuthRequestUpstream"
																						component="div"
																						className="invalid-feedback w-0 min-w-100"
																					/>
																				</>
																			)}
																		</Field>
																	</span>
																</label>
															</div>
														)}
													</div>
												</div>
												<div className="my-3">
													<h4 className="py-2">
														<T id="proxy-host.global-access-lists" />
													</h4>
													<AccessFields
														disabled={!canManage}
														name="npmplusAccessListIds"
														typeFieldName="npmplusAccessListType"
														authRequest={values.npmplusAuthRequest}
													/>
												</div>
												{(advVisible ||
													(!canManage && values?.npmplusLocationConfig?.trim())) && (
													<div className="">
														<Field name="npmplusLocationConfig">
															{({ field }) =>
																currentUser?.npmplusIsAdmin ? (
																	<textarea
																		className="form-control font-monospace"
																		spellCheck={false}
																		placeholder={intl.formatMessage({
																			id: "nginx-config.placeholder",
																		})}
																		rows={8}
																		{...field}
																	/>
																) : (
																	<CodeBlock code={field.value} />
																)
															}
														</Field>
													</div>
												)}
											</fieldset>
											<div className="tab-pane" id="tab-locations">
												<LocationsFields disabled={!canManage} isClone={isClone} />
											</div>
											<fieldset className="tab-pane" id="tab-ssl" disabled={!canManage}>
												<SSLCertificateField
													disabled={!canManage}
													name="certificateId"
													label="ssl-certificate"
													allowNew
												/>

												<SSLOptionsFields color="bg-lime" forProxyHost />
											</fieldset>
											<fieldset className="tab-pane" id="tab-notes" disabled={!canManage}>
												<NotesField />
											</fieldset>
											<fieldset className="tab-pane" id="tab-advanced" disabled={!canManage}>
												<NginxConfigField />
												<div className="row mt-3">
													<div className="col-md-12 mb-3">
														<GroupField
															labelId="proxy-host.group"
															datalistId="group-suggestions-proxy"
															suggestions={suggestions}
														/>
													</div>
												</div>
											</fieldset>
										</div>
									</div>
								</div>
							</div>
							<div className="modal-footer">
								<Button onClick={close}>
									<T id={canManage ? "cancel" : "action.close"} />
								</Button>
								{canManage && (
									<Button type="submit" color="lime" className="ms-auto">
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

const showProxyHostModal = (id, isClone) => {
	showModal(ProxyHostModal, { id, isClone });
};

export { showProxyHostModal };
