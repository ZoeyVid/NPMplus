import {
	IconAlertTriangle,
	IconArrowDown,
	IconArrowUp,
	IconChevronDown,
	IconChevronRight,
	IconPlus,
	IconSearch,
	IconSettings,
	IconTrash,
	IconX,
} from "@tabler/icons-react";
import cn from "clsx";
import { Field, FieldArray, useFormikContext } from "formik";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { AccessFields, CodeBlock, UpstreamHostInput } from "src/components";
import { useUpstreams, useUser } from "src/hooks";
import { intl, T } from "src/locale";
import { forwardSummary } from "src/modules/Forward";
import { hasPermission } from "src/modules/Permissions";
import { isAdminTarget, validateAdminTarget, validateNumber, validateUpstreamUrl } from "src/modules/Validations";

let nextUiKey = 0;

export const createUiLocation = (item) => ({
	enabled: true,
	path: "",
	locationType: "",
	npmplusLocationConfig: "",
	forwardScheme: "http",
	forwardHost: "",
	forwardPort: "",
	npmplusAccessListIds: [],
	npmplusNoindex: false,
	npmplusDisableCrowdsecAppsec: false,
	npmplusProxyResponseBuffering: "on_auto",
	npmplusDisableProxyRequestBuffering: false,
	npmplusUpstreamCompression: false,
	npmplusFancyindex: false,
	npmplusXFrameOptions: "SAMEORIGIN",
	npmplusAuthRequest: "global",
	npmplusAuthRequestUpstream: "",
	npmplusAccessListType: "global",
	...item,
	uiKey: nextUiKey++,
});

const requestBufferingTitle = ({ npmplusDisableCrowdsecAppsec, forwardScheme }) => {
	if (!npmplusDisableCrowdsecAppsec && ["http", "https"].includes(forwardScheme)) {
		return intl.formatMessage({ id: "host.flags.disable-request-buffering.requires-appsec" });
	}
	return null;
};

export function LocationsFields({ name = "locations", disabled, isClone }) {
	const { data: currentUser } = useUser("me");
	const { data: proxyUpstreams } = useUpstreams("proxy");
	const { values: hostValues, initialValues, setFieldValue } = useFormikContext();
	const values = hostValues[name];
	const [advVisible, setAdvVisible] = useState([]);
	const [expanded, setExpanded] = useState([]);
	const [filter, setFilter] = useState("");
	const scrollToKey = useRef(null);
	const canManageAcme = hasPermission(
		"certificates",
		"manage",
		currentUser?.permissions,
		currentUser?.npmplusIsAdmin,
	);
	const lockedKeys =
		canManageAcme || isClone
			? []
			: initialValues[name]
					.filter(({ path }) => path.startsWith("/.well-known/acme-challenge/"))
					.map(({ uiKey }) => uiKey);

	const upstreams = {};
	for (const location of values) {
		if (location.enabled) {
			const provider = location.npmplusAuthRequest?.replace("-send-basic-auth", "");
			upstreams[provider] ??= new Set();
			upstreams[provider].add(location.npmplusAuthRequestUpstream);
		}
	}

	const authRequestUpstreamErrors = values.map((item) => {
		const provider = item.npmplusAuthRequest?.replace("-send-basic-auth", "");
		if (!item.enabled) return "";
		if (hostValues.npmplusAuthRequest?.replace("-send-basic-auth", "") === provider) {
			if (!item.npmplusAuthRequestUpstream) return "";
		} else if (upstreams[provider].size < 2) {
			return "";
		}
		return intl.formatMessage({ id: "proxy-host.location-auth-request-upstream-error" });
	});

	const handleAdd = (push) => {
		const item = createUiLocation();
		push(item);
		setExpanded([...expanded, item.uiKey]);
		setFilter("");
		scrollToKey.current = item.uiKey;
	};

	const handleDisableCrowdsecAppsecChange = (e, field, idx) => {
		field.onChange(e);
		if (!e.target.checked) void setFieldValue(`${name}.${idx}.npmplusDisableProxyRequestBuffering`, false);
	};

	const handleAuthRequestChange = (e, field, idx) => {
		field.onChange(e);
		if (["none", "global"].includes(e.target.value)) {
			void setFieldValue(`${name}.${idx}.npmplusAuthRequestUpstream`, "");
		}
	};

	const handleForwardSchemeChange = (e, field, idx) => {
		field.onChange(e);
		const scheme = e.target.value;
		if (scheme === "empty") return;
		if (!["http", "https"].includes(scheme)) {
			void setFieldValue(`${name}.${idx}.npmplusDisableProxyRequestBuffering`, false);
			void setFieldValue(`${name}.${idx}.npmplusProxyResponseBuffering`, "on_auto");
		}
		if (scheme === "path") {
			void setFieldValue(`${name}.${idx}.npmplusUpstreamCompression`, false);
		} else {
			void setFieldValue(`${name}.${idx}.npmplusFancyindex`, false);
		}
	};

	return (
		<FieldArray name={name} validateOnChange={false}>
			{({ push, remove, swap }) => {
				const header = (
					<div className={cn("row g-2", values.length ? "mb-3" : "justify-content-center my-3")}>
						{values.length > 0 && (
							<div className="col">
								<div className="input-group">
									<span className="input-group-text">
										<IconSearch size={16} />
									</span>
									<input
										type="text"
										className="form-control"
										autoComplete="off"
										placeholder={intl.formatMessage({ id: "location.filter" })}
										value={filter}
										onChange={(e) => setFilter(e.target.value)}
										onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
									/>

									<button
										type="button"
										className="btn btn-icon"
										title={intl.formatMessage({ id: "action.clear" })}
										onClick={() => setFilter("")}
									>
										<IconX size={16} />
									</button>
								</div>
							</div>
						)}
						<div className="col-auto">
							<button type="button" className="btn" onClick={() => handleAdd(push)} disabled={disabled}>
								<IconPlus size={16} className="me-1" />
								<T id="action.add-location" />
							</button>
						</div>
					</div>
				);
				if (values.length === 0) return header;
				return (
					<>
						{header}
						{!values.some((item) =>
							`${item.locationType}${item.path} ${forwardSummary(item, proxyUpstreams)}`
								.toLowerCase()
								.includes(filter.trim().toLowerCase()),
						) && (
							<div className="text-secondary text-center my-3">
								<T id="empty-search" />
							</div>
						)}
						{values.map((item, idx) => (
							<div
								key={item.uiKey}
								ref={(node) => {
									if (node && scrollToKey.current === item.uiKey) {
										scrollToKey.current = null;
										node.scrollIntoView({ block: "nearest" });
									}
								}}
								className={cn(
									"card card-active border-light-subtle mb-2",
									!`${item.locationType}${item.path} ${forwardSummary(item, proxyUpstreams)}`
										.toLowerCase()
										.includes(filter.trim().toLowerCase()) && "d-none",
								)}
							>
								<div
									className={cn(
										"card-header p-2 border-light-subtle",
										!expanded.includes(item.uiKey) && "border-bottom-0",
									)}
								>
									<button
										type="button"
										className="d-flex flex-fill align-self-stretch align-items-center overflow-hidden p-0 text-start text-body bg-transparent border-0"
										onClick={() =>
											setExpanded(
												expanded.includes(item.uiKey)
													? expanded.filter((i) => i !== item.uiKey)
													: [...expanded, item.uiKey],
											)
										}
									>
										{expanded.includes(item.uiKey) ? (
											<IconChevronDown size={16} />
										) : (
											<IconChevronRight size={16} />
										)}
										<span className="ms-2 fw-medium text-truncate">{`${item.locationType}${item.path}`}</span>
										<span className="ms-2 text-secondary text-truncate">
											{forwardSummary(item, proxyUpstreams)}
										</span>
										{item.npmplusLocationConfig?.trim() && (
											<span
												className="ms-2 text-secondary d-flex align-items-center flex-shrink-0"
												title={intl.formatMessage({ id: "nginx-config.location.label" })}
											>
												<IconSettings size={16} />
											</span>
										)}
									</button>
									{!filter.trim() && idx > 0 && (
										<button
											type="button"
											title={intl.formatMessage({ id: "action.move-up" })}
											className="btn btn-action ms-2"
											onClick={() => swap(idx - 1, idx)}
											disabled={disabled}
										>
											<IconArrowUp size={16} className="icon" />
										</button>
									)}
									{!filter.trim() && idx < values.length - 1 && (
										<button
											type="button"
											title={intl.formatMessage({ id: "action.move-down" })}
											className="btn btn-action ms-2"
											onClick={() => swap(idx, idx + 1)}
											disabled={disabled}
										>
											<IconArrowDown size={16} className="icon" />
										</button>
									)}
									<button
										type="button"
										className="btn btn-action ms-2"
										title={intl.formatMessage({ id: "action.delete" })}
										onClick={() => remove(idx)}
										disabled={disabled || lockedKeys.includes(item.uiKey)}
									>
										<IconTrash size={16} className="icon" />
									</button>
								</div>
								<fieldset
									className={cn("card-body", !expanded.includes(item.uiKey) && "d-none")}
									disabled={disabled || lockedKeys.includes(item.uiKey)}
									onInvalid={() =>
										flushSync(() => {
											setFilter("");
											setExpanded((keys) =>
												keys.includes(item.uiKey) ? keys : [...keys, item.uiKey],
											);
										})
									}
								>
									<div className="row mb-3">
										<label className="row cursor-pointer" htmlFor={`enabled-${item.uiKey}`}>
											<span className="col">
												<T id="enabled" />
											</span>
											<span className="col-auto">
												<span className="form-check form-check-single form-switch">
													<Field name={`${name}.${idx}.enabled`} type="checkbox">
														{({ field }) => (
															<input
																id={`enabled-${item.uiKey}`}
																className={cn("form-check-input", {
																	"bg-lime": item.enabled,
																})}
																type="checkbox"
																{...field}
															/>
														)}
													</Field>
												</span>
											</span>
										</label>
									</div>
									<div className="row">
										<div className="col-md-10">
											<div className="input-group mb-3">
												<span className="input-group-text">
													<T id="location" />
												</span>
												<Field name={`${name}.${idx}.locationType`}>
													{({ field }) => (
														<select
															id={`locationType-${item.uiKey}`}
															className="form-select w-auto flex-grow-0"
															disabled={
																!currentUser?.npmplusIsAdmin &&
																(item.forwardScheme === "path" ||
																	isAdminTarget(item.forwardHost) ||
																	item.npmplusLocationConfig)
															}
															{...field}
														>
															<option value="" />
															<option value="@">@</option>
															<option value="$">$</option>
															<option value="=">=</option>
															<option value="~">~</option>
															<option value="~*">~*</option>
															<option value="^~">^~</option>
														</select>
													)}
												</Field>
												<Field
													name={`${name}.${idx}.path`}
													validate={(value) => {
														if (
															!canManageAcme &&
															!lockedKeys.includes(item.uiKey) &&
															value?.startsWith("/.well-known/acme-challenge/")
														) {
															return intl.formatMessage({
																id: "proxy-host.location-acme-challenge-certificates-only",
															});
														}
													}}
												>
													{({ field, meta }) => (
														<>
															<input
																type="text"
																className={`form-control ${meta.error ? "is-invalid" : ""}`}
																placeholder="/path"
																autoComplete="off"
																required
																pattern="\S{1,255}"
																disabled={
																	!currentUser?.npmplusIsAdmin &&
																	(item.forwardScheme === "path" ||
																		isAdminTarget(item.forwardHost) ||
																		item.npmplusLocationConfig)
																}
																{...field}
															/>
															{meta.error && (
																<div className="invalid-feedback">{meta.error}</div>
															)}
														</>
													)}
												</Field>
											</div>
										</div>
										<div className="col-md-2 text-end">
											<button
												type="button"
												className="btn p-0"
												title={intl.formatMessage({ id: "nginx-config.location.label" })}
												onClick={() =>
													setAdvVisible(
														advVisible.includes(item.uiKey)
															? advVisible.filter((i) => i !== item.uiKey)
															: [...advVisible, item.uiKey],
													)
												}
											>
												<IconSettings size={20} />
												{item?.npmplusLocationConfig?.trim() ? "*" : ""}
											</button>
										</div>
									</div>
									{!item.path?.endsWith("/") &&
										(item.locationType === "" || item.locationType === "^~") && (
											<p className="text-warning">
												<IconAlertTriangle size={16} className="me-1" />
												<T id="proxy-host.location-no-trailing-slash-warning" />
											</p>
										)}
									<div className="row">
										<div className="col-md-3">
											<div className="mb-3">
												<label className="form-label" htmlFor={`forwardScheme-${item.uiKey}`}>
													<T id="host.forward-scheme" />
												</label>
												<Field name={`${name}.${idx}.forwardScheme`}>
													{({ field }) => (
														<select
															id={`forwardScheme-${item.uiKey}`}
															className="form-control"
															required
															{...field}
															onChange={(e) => handleForwardSchemeChange(e, field, idx)}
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
													)}
												</Field>
											</div>
										</div>
										<div className="col-md-6">
											<div className="mb-3">
												<label className="form-label" htmlFor={`forwardHost-${item.uiKey}`}>
													<T id="proxy-host.forward-host-path" />
												</label>
												<Field
													name={`${name}.${idx}.forwardHost`}
													validate={(value) =>
														validateAdminTarget(
															value,
															currentUser?.npmplusIsAdmin,
															isClone
																? undefined
																: initialValues[name].find(
																		(location) =>
																			location.path === item.path &&
																			location.locationType === item.locationType,
																	)?.forwardHost,
															item.forwardScheme,
														)
													}
												>
													{({ field, meta }) => (
														<>
															<UpstreamHostInput
																type="proxy"
																withPath
																enabled={item.forwardScheme !== "path"}
																field={field}
																setValue={(value) =>
																	setFieldValue(`${name}.${idx}.forwardHost`, value)
																}
																id={`forwardHost-${item.uiKey}`}
																className={`form-control ${meta.error ? "is-invalid" : ""}`}
																required={item.forwardScheme !== "empty"}
																pattern="(?=\S{0,255}$)[^\s\/]{0,253}(\/\S*)?"
																placeholder={intl.formatMessage(
																	{ id: "example" },
																	{ value: "10.0.0.1/path/" },
																)}
																disabled={
																	!currentUser?.npmplusIsAdmin &&
																	item.forwardScheme === "path"
																}
															/>
															{meta.error && (
																<div className="invalid-feedback">{meta.error}</div>
															)}
														</>
													)}
												</Field>
											</div>
										</div>
										<div className="col-md-3">
											<div className="mb-3">
												<label className="form-label" htmlFor={`forwardPort-${item.uiKey}`}>
													<T id="host.forward-port" />
												</label>
												<Field
													name={`${name}.${idx}.forwardPort`}
													validate={(value) => validateNumber(value, 65535)}
												>
													{({ field, meta }) => (
														<>
															<input
																id={`forwardPort-${item.uiKey}`}
																type="text"
																inputMode="numeric"
																pattern="[1-9][0-9]*"
																className={`form-control ${meta.error ? "is-invalid" : ""}`}
																placeholder={intl.formatMessage(
																	{ id: "example" },
																	{ value: "8081" },
																)}
																disabled={
																	item.forwardScheme === "path" ||
																	item.forwardHost.startsWith("cu_") ||
																	item.forwardHost.startsWith("up_")
																}
																{...field}
															/>
															{meta.error && (
																<div className="invalid-feedback">{meta.error}</div>
															)}
														</>
													)}
												</Field>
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
														htmlFor={`npmplusNoindex-${item.uiKey}`}
													>
														<span className="col">
															<T id="host.flags.send-noindex" />
														</span>
														<span className="col-auto">
															<span className="form-check form-check-single form-switch">
																<Field
																	name={`${name}.${idx}.npmplusNoindex`}
																	type="checkbox"
																>
																	{({ field }) => (
																		<input
																			id={`npmplusNoindex-${item.uiKey}`}
																			className={cn("form-check-input", {
																				"bg-lime": item.npmplusNoindex,
																			})}
																			type="checkbox"
																			{...field}
																		/>
																	)}
																</Field>
															</span>
														</span>
													</label>
												</div>
												<div>
													<label
														className="row cursor-pointer"
														htmlFor={`npmplusDisableCrowdsecAppsec-${item.uiKey}`}
													>
														<span className="col">
															<T id="host.flags.disable-crowdsec-appsec" />
														</span>
														<span className="col-auto">
															<span className="form-check form-check-single form-switch">
																<Field
																	name={`${name}.${idx}.npmplusDisableCrowdsecAppsec`}
																	type="checkbox"
																>
																	{({ field }) => (
																		<input
																			id={`npmplusDisableCrowdsecAppsec-${item.uiKey}`}
																			className={cn("form-check-input", {
																				"bg-lime":
																					item.npmplusDisableCrowdsecAppsec,
																			})}
																			type="checkbox"
																			{...field}
																			onChange={(e) =>
																				handleDisableCrowdsecAppsecChange(
																					e,
																					field,
																					idx,
																				)
																			}
																		/>
																	)}
																</Field>
															</span>
														</span>
													</label>
												</div>
												<div>
													<label
														className="row cursor-pointer"
														htmlFor={`npmplusDisableProxyRequestBuffering-${item.uiKey}`}
													>
														<span className="col">
															<T id="host.flags.disable-request-buffering" />
														</span>
														<span className="col-auto">
															<span
																className="form-check form-check-single form-switch"
																title={requestBufferingTitle(item)}
															>
																<Field
																	name={`${name}.${idx}.npmplusDisableProxyRequestBuffering`}
																	type="checkbox"
																>
																	{({ field }) => (
																		<input
																			id={`npmplusDisableProxyRequestBuffering-${item.uiKey}`}
																			className={cn("form-check-input", {
																				"bg-lime":
																					item.npmplusDisableProxyRequestBuffering,
																			})}
																			type="checkbox"
																			{...field}
																			disabled={
																				!item.npmplusDisableCrowdsecAppsec ||
																				!["http", "https"].includes(
																					item.forwardScheme,
																				)
																			}
																		/>
																	)}
																</Field>
															</span>
														</span>
													</label>
												</div>
												<div>
													<label
														className="row cursor-pointer"
														htmlFor={`npmplusProxyResponseBuffering-${item.uiKey}`}
													>
														<span className="col">
															<T id="host.flags.response-buffering" />
														</span>
														<span className="col-auto">
															<Field
																name={`${name}.${idx}.npmplusProxyResponseBuffering`}
															>
																{({ field }) => (
																	<select
																		id={`npmplusProxyResponseBuffering-${item.uiKey}`}
																		className="form-select"
																		required
																		{...field}
																		disabled={
																			!["http", "https"].includes(
																				item.forwardScheme,
																			)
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
														htmlFor={`npmplusUpstreamCompression-${item.uiKey}`}
													>
														<span className="col">
															<T id="host.flags.upstream-compression" />
														</span>
														<span className="col-auto">
															<span className="form-check form-check-single form-switch">
																<Field
																	name={`${name}.${idx}.npmplusUpstreamCompression`}
																	type="checkbox"
																>
																	{({ field }) => (
																		<input
																			id={`npmplusUpstreamCompression-${item.uiKey}`}
																			className={cn("form-check-input", {
																				"bg-lime":
																					item.npmplusUpstreamCompression,
																			})}
																			type="checkbox"
																			{...field}
																			disabled={["path", "empty"].includes(
																				item.forwardScheme,
																			)}
																		/>
																	)}
																</Field>
															</span>
														</span>
													</label>
												</div>
												<div>
													<label
														className="row cursor-pointer"
														htmlFor={`npmplusFancyindex-${item.uiKey}`}
													>
														<span className="col">
															<T id="host.flags.fancyindex" />
														</span>
														<span className="col-auto">
															<span className="form-check form-check-single form-switch">
																<Field
																	name={`${name}.${idx}.npmplusFancyindex`}
																	type="checkbox"
																>
																	{({ field }) => (
																		<input
																			id={`npmplusFancyindex-${item.uiKey}`}
																			className={cn("form-check-input", {
																				"bg-lime": item.npmplusFancyindex,
																			})}
																			type="checkbox"
																			{...field}
																			disabled={item.forwardScheme !== "path"}
																		/>
																	)}
																</Field>
															</span>
														</span>
													</label>
												</div>
												<div>
													<label
														className="row cursor-pointer"
														htmlFor={`npmplusXFrameOptions-${item.uiKey}`}
													>
														<span className="col">X-Frame-Options</span>
														<span className="col-auto">
															<Field name={`${name}.${idx}.npmplusXFrameOptions`}>
																{({ field }) => (
																	<select
																		id={`npmplusXFrameOptions-${item.uiKey}`}
																		className="form-select"
																		required
																		{...field}
																	>
																		<option value="SAMEORIGIN">SAMEORIGIN</option>
																		<option value="DENY">DENY</option>
																		<option value="none">none</option>
																		<option value="upstream">upstream</option>
																	</select>
																)}
															</Field>
														</span>
													</label>
												</div>
												<div>
													<label
														className="row cursor-pointer"
														htmlFor={`npmplusAuthRequest-${item.uiKey}`}
													>
														<span className="col">
															<T id="host.auth-request" />
														</span>
														<span className="col-auto">
															<Field name={`${name}.${idx}.npmplusAuthRequest`}>
																{({ field }) => (
																	<select
																		id={`npmplusAuthRequest-${item.uiKey}`}
																		className="form-select"
																		required
																		{...field}
																		onChange={(e) =>
																			handleAuthRequestChange(e, field, idx)
																		}
																	>
																		<option value="global">
																			{intl.formatMessage({
																				id: "access-list.global",
																			})}
																		</option>
																		<option value="none">none</option>
																		<option value="anubis">anubis</option>
																		<option value="tinyauth">tinyauth</option>
																		<option value="tinyauth-send-basic-auth">
																			tinyauth-send-basic-auth
																		</option>
																		<option value="oauth2proxy">oauth2proxy</option>
																		<option value="voidauth">voidauth</option>
																		<option value="authelia">
																			authelia (modern)
																		</option>
																		<option value="authentik">authentik</option>
																		<option value="authentik-send-basic-auth">
																			authentik-send-basic-auth
																		</option>
																	</select>
																)}
															</Field>
														</span>
													</label>
												</div>
												{!["none", "global"].includes(item.npmplusAuthRequest) && (
													<div>
														<label
															className="row cursor-pointer"
															htmlFor={`npmplusAuthRequestUpstream-${item.uiKey}`}
														>
															<span className="col">
																<T id="host.auth-request-upstream" />
															</span>
															<span className="col-auto">
																<Field
																	name={`${name}.${idx}.npmplusAuthRequestUpstream`}
																	validate={(value) =>
																		validateUpstreamUrl(
																			value,
																			item.npmplusAuthRequest,
																		)
																	}
																>
																	{({ field, meta }) => (
																		<>
																			<input
																				id={`npmplusAuthRequestUpstream-${item.uiKey}`}
																				type="text"
																				className={`form-control ${meta.touched && meta.error ? "is-invalid" : ""}`}
																				placeholder={intl.formatMessage({
																					id: "host.auth-request-upstream.placeholder",
																				})}
																				maxLength={255}
																				pattern="^https?://(([^\s\/:]+|\[[0-9a-fA-F:]+\]):[0-9]+|cu_[^\s\/:]+|up_[0-9]+)$"
																				{...field}
																				ref={(input) =>
																					input?.setCustomValidity(
																						authRequestUpstreamErrors[idx],
																					)
																				}
																			/>
																			{meta.touched && meta.error && (
																				<div className="invalid-feedback w-0 min-w-100">
																					{meta.error}
																				</div>
																			)}
																		</>
																	)}
																</Field>
																{authRequestUpstreamErrors[idx] && (
																	<div className="invalid-feedback d-block w-0 min-w-100">
																		{authRequestUpstreamErrors[idx]}
																	</div>
																)}
															</span>
														</label>
													</div>
												)}
											</div>
										</div>
										<div className="my-3">
											<h4 className="py-2">
												<T id="proxy-host.access-lists" />
											</h4>
											<AccessFields
												location={item.path}
												name={`${name}.${idx}.npmplusAccessListIds`}
												typeFieldName={`${name}.${idx}.npmplusAccessListType`}
												disabled={disabled || lockedKeys.includes(item.uiKey)}
												authRequest={item.npmplusAuthRequest.replace(
													"global",
													hostValues.npmplusAuthRequest,
												)}
											/>
										</div>
									</div>
									{(advVisible.includes(item.uiKey) ||
										((disabled || lockedKeys.includes(item.uiKey)) &&
											item.npmplusLocationConfig?.trim())) && (
										<div className="">
											<Field name={`${name}.${idx}.npmplusLocationConfig`}>
												{({ field }) =>
													currentUser?.npmplusIsAdmin ? (
														<textarea
															className="form-control font-monospace"
															spellCheck={false}
															placeholder={intl.formatMessage({
																id: "nginx-config.placeholder",
															})}
															{...field}
															rows={8}
														/>
													) : (
														<CodeBlock code={field.value} />
													)
												}
											</Field>
										</div>
									)}
								</fieldset>
							</div>
						))}
					</>
				);
			}}
		</FieldArray>
	);
}
