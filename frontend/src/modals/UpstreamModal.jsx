import { IconArrowDown, IconArrowUp, IconX } from "@tabler/icons-react";
import cn from "clsx";
import { ErrorMessage, Field, FieldArray, Form, Formik } from "formik";
import { useState } from "react";
import { createUpstream, updateUpstream } from "src/api/backend";
import { Alert, Button, CodeBlock, GroupField, Loading, Modal, NotesField, showModal } from "src/components";
import { useGroupSuggestions, useUpstream, useUpstreams, useUser } from "src/hooks";
import { intl, T } from "src/locale";
import { hasPermission } from "src/modules/Permissions";
import { showTabOfInvalid, validateString } from "src/modules/Validations";
import { showObjectSuccess } from "src/notifications";

const blankServer = {
	host: "",
	port: "",
	service: "",
	weight: "",
	maxFails: "",
	failTimeout: "",
	backup: false,
	down: false,
	drain: false,
};

const showUpstreamModal = (type, id, isClone) => {
	showModal(UpstreamModal, { type, id, isClone });
};

const UpstreamModal = ({ type, id, isClone, remove, close, formRef }) => {
	const { data, isPending, error } = useUpstream(type, id);
	const { data: allUpstreams } = useUpstreams(type);
	const suggestions = useGroupSuggestions(allUpstreams);
	const { data: currentUser } = useUser("me");
	const object = `${type}-upstream`;
	const canManage = hasPermission(
		type === "proxy" ? "npmplusProxyUpstreams" : "npmplusStreamUpstreams",
		"manage",
		currentUser?.permissions,
		currentUser?.npmplusIsAdmin,
	);
	const [errorMsg, setErrorMsg] = useState(null);

	const onSubmit = async (values) => {
		setErrorMsg(null);

		const payload = {
			id: id === "new" || isClone ? undefined : id,
			...values,
			servers: values.servers.map(({ drain, ...server }) => ({
				...server,
				port:
					server.service || server.host.toLowerCase().startsWith("unix:") || server.port === ""
						? null
						: Number(server.port),
				service: server.host.toLowerCase().startsWith("unix:") ? "" : server.service,
				weight: server.weight === "" ? null : Number(server.weight),
				maxFails: server.maxFails === "" ? null : Number(server.maxFails),
				failTimeout: server.failTimeout === "" ? null : Number(server.failTimeout),
				backup: ["round_robin", "least_conn", "least_time"].includes(values.method) && server.backup,
				...(type === "proxy" && { drain: values.stickyCookie && drain }),
			})),
		};

		try {
			await (payload.id ? updateUpstream(type, payload) : createUpstream(type, payload));
			showObjectSuccess(object, "saved");
			remove();
		} catch (err) {
			if (err.payload?.error?.output) {
				setErrorMsg(<CodeBlock code={err.payload.error.output} />);
			} else {
				setErrorMsg(<T id={err.message} />);
			}
		}
	};

	return (
		<Modal size="lg" backdrop={canManage && "static"}>
			<Modal.Header>
				<T id={id !== "new" && !isClone ? "object.edit" : "object.add"} tData={{ object }} />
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
						name: data?.name,
						method: data?.method,
						hashKey: data?.hashKey,
						hashConsistent: data?.hashConsistent,
						leastTimeMode: data?.leastTimeMode,
						leastTimeInflight: data?.leastTimeInflight,
						randomTwo: data?.randomTwo,
						...(type === "proxy" && {
							stickyCookie: data?.stickyCookie,
							stickyCookieName: data?.stickyCookieName,
							stickyExpires: data?.stickyExpires,
							stickyDomain: data?.stickyDomain,
							stickyPath: data?.stickyPath,
							stickyHttponly: data?.stickyHttponly,
							stickySecure: data?.stickySecure,
							stickySamesite: data?.stickySamesite,
						}),
						npmplusGroup: data?.npmplusGroup,
						npmplusNotes: data?.npmplusNotes,
						servers: data?.servers.length
							? data.servers
									.filter(
										(server) =>
											!(
												isClone &&
												!currentUser?.npmplusIsAdmin &&
												server.host.toLowerCase().startsWith("unix:")
											),
									)
									.map(({ id: serverId, upstreamId, position, ...server }) => ({
										...blankServer,
										...Object.fromEntries(
											Object.entries(server).map(([key, value]) => [key, value ?? ""]),
										),
									}))
							: [blankServer],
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
												<a href="#tab-servers" className="nav-link" data-bs-toggle="tab">
													<T id="upstream.servers" />
												</a>
											</li>
											<li className="nav-item">
												<a href="#tab-notes" className="nav-link" data-bs-toggle="tab">
													<T id="notes" />
													{values?.npmplusNotes?.trim() ? "*" : ""}
												</a>
											</li>
										</ul>
									</div>
									<div className="card-body">
										<fieldset className="tab-content" disabled={!canManage}>
											<div className="tab-pane active show" id="tab-details">
												<Field name="name" validate={(value) => validateString(value, 1, 255)}>
													{({ field, meta }) => (
														<div className="mb-3">
															<label htmlFor="name" className="form-label">
																<T id="column.name" />
															</label>
															<input
																id="name"
																type="text"
																required
																autoComplete="off"
																className={cn("form-control", {
																	"is-invalid": meta.touched && meta.error,
																})}
																{...field}
															/>
															<ErrorMessage
																name="name"
																component="div"
																className="invalid-feedback"
															/>
														</div>
													)}
												</Field>
												<div className="mb-3">
													<label htmlFor="method" className="form-label">
														<T id="upstream.method" />
													</label>
													<Field
														name="method"
														as="select"
														id="method"
														className="form-select"
													>
														<option value="round_robin">
															<T id="upstream.method.round_robin" />
														</option>
														<option value="least_conn">
															<T id="upstream.method.least_conn" />
														</option>
														{type === "proxy" && (
															<option value="ip_hash">
																<T id="upstream.method.ip_hash" />
															</option>
														)}
														<option value="hash">
															<T id="upstream.method.hash" />
														</option>
														<option value="least_time">
															<T id="upstream.method.least_time" />
														</option>
														<option value="random">
															<T id="upstream.method.random" />
														</option>
													</Field>
												</div>
												<div className="divide-y">
													{values.method === "hash" && (
														<>
															<div className="pb-3">
																<Field name="hashKey">
																	{({ field }) => (
																		<>
																			<label
																				className="form-label"
																				htmlFor="hashKey"
																			>
																				<T id="upstream.hash-key" />
																			</label>
																			<input
																				id="hashKey"
																				type="text"
																				className="form-control"
																				placeholder="$remote_addr"
																				required
																				{...field}
																			/>
																		</>
																	)}
																</Field>
															</div>
															<div>
																<label
																	className="row cursor-pointer"
																	htmlFor="hashConsistent"
																>
																	<span className="col">
																		<T id="upstream.hash-consistent" />
																	</span>
																	<span className="col-auto">
																		<Field name="hashConsistent" type="checkbox">
																			{({ field }) => (
																				<span className="form-check form-check-single form-switch">
																					<input
																						{...field}
																						id="hashConsistent"
																						className={cn(
																							"form-check-input",
																							{
																								"bg-lime":
																									type === "proxy" &&
																									field.checked,
																							},
																						)}
																						type="checkbox"
																					/>
																				</span>
																			)}
																		</Field>
																	</span>
																</label>
															</div>
														</>
													)}
													{values.method === "least_time" && (
														<>
															<div className="pb-3">
																<label htmlFor="leastTimeMode" className="form-label">
																	<T id="upstream.least-time-mode" />
																</label>
																<Field
																	name="leastTimeMode"
																	as="select"
																	id="leastTimeMode"
																	className="form-select"
																>
																	{type === "proxy" && (
																		<option value="header">
																			<T id="upstream.least-time.header" />
																		</option>
																	)}
																	{type === "stream" && (
																		<>
																			<option value="connect">
																				<T id="upstream.least-time.connect" />
																			</option>
																			<option value="first_byte">
																				<T id="upstream.least-time.first_byte" />
																			</option>
																		</>
																	)}
																	<option value="last_byte">
																		<T id="upstream.least-time.last_byte" />
																	</option>
																</Field>
															</div>
															<div>
																<label
																	className="row cursor-pointer"
																	htmlFor="leastTimeInflight"
																>
																	<span className="col">
																		<T id="upstream.least-time-inflight" />
																	</span>
																	<span className="col-auto">
																		<Field name="leastTimeInflight" type="checkbox">
																			{({ field }) => (
																				<span className="form-check form-check-single form-switch">
																					<input
																						{...field}
																						id="leastTimeInflight"
																						className={cn(
																							"form-check-input",
																							{
																								"bg-lime":
																									type === "proxy" &&
																									field.checked,
																							},
																						)}
																						type="checkbox"
																					/>
																				</span>
																			)}
																		</Field>
																	</span>
																</label>
															</div>
														</>
													)}
													{values.method === "random" && (
														<div>
															<label className="row cursor-pointer" htmlFor="randomTwo">
																<span className="col">
																	<T id="upstream.random-two" />
																</span>
																<span className="col-auto">
																	<Field name="randomTwo" type="checkbox">
																		{({ field }) => (
																			<span className="form-check form-check-single form-switch">
																				<input
																					{...field}
																					id="randomTwo"
																					className={cn("form-check-input", {
																						"bg-lime":
																							type === "proxy" &&
																							field.checked,
																					})}
																					type="checkbox"
																				/>
																			</span>
																		)}
																	</Field>
																</span>
															</label>
														</div>
													)}
													{type === "proxy" && (
														<div>
															<label
																className="row cursor-pointer"
																htmlFor="stickyCookie"
															>
																<span className="col">
																	<T id="upstream.sticky-cookie" />
																</span>
																<span className="col-auto">
																	<Field name="stickyCookie" type="checkbox">
																		{({ field }) => (
																			<span className="form-check form-check-single form-switch">
																				<input
																					{...field}
																					id="stickyCookie"
																					className={cn("form-check-input", {
																						"bg-lime":
																							type === "proxy" &&
																							field.checked,
																					})}
																					type="checkbox"
																				/>
																			</span>
																		)}
																	</Field>
																</span>
															</label>
														</div>
													)}
												</div>
												{type === "proxy" && values.stickyCookie && (
													<div className="row mt-3">
														<div className="col-md-6">
															<Field name="stickyCookieName">
																{({ field }) => (
																	<div className="mb-3">
																		<label
																			className="form-label"
																			htmlFor="stickyCookieName"
																		>
																			<T id="upstream.sticky-cookie-name" />
																		</label>
																		<input
																			id="stickyCookieName"
																			type="text"
																			className="form-control"
																			pattern="[A-Za-z0-9_\-]{1,255}"
																			required
																			{...field}
																		/>
																	</div>
																)}
															</Field>
														</div>
														<div className="col-md-6">
															<Field name="stickyExpires">
																{({ field }) => (
																	<div className="mb-3">
																		<label
																			className="form-label"
																			htmlFor="stickyExpires"
																		>
																			<T id="upstream.sticky-expires" />
																		</label>
																		<input
																			id="stickyExpires"
																			type="text"
																			className="form-control"
																			pattern="max|([0-9]+[smhdwMy]?)+"
																			placeholder="1h"
																			{...field}
																		/>
																	</div>
																)}
															</Field>
														</div>
														<div className="col-md-6">
															<Field name="stickyDomain">
																{({ field }) => (
																	<div className="mb-3">
																		<label
																			className="form-label"
																			htmlFor="stickyDomain"
																		>
																			<T id="upstream.sticky-domain" />
																		</label>
																		<input
																			id="stickyDomain"
																			type="text"
																			className="form-control"
																			placeholder=".example.com"
																			{...field}
																		/>
																	</div>
																)}
															</Field>
														</div>
														<div className="col-md-6">
															<Field name="stickyPath">
																{({ field }) => (
																	<div className="mb-3">
																		<label
																			className="form-label"
																			htmlFor="stickyPath"
																		>
																			<T id="upstream.sticky-path" />
																		</label>
																		<input
																			id="stickyPath"
																			type="text"
																			className="form-control"
																			placeholder="/"
																			{...field}
																		/>
																	</div>
																)}
															</Field>
														</div>
														<div className="col-md-6 mb-3">
															<label htmlFor="stickySamesite" className="form-label">
																<T id="upstream.sticky-samesite" />
															</label>
															<Field
																name="stickySamesite"
																as="select"
																id="stickySamesite"
																className="form-select"
															>
																<option value="">
																	{intl.formatMessage({ id: "upstream.not-set" })}
																</option>
																<option value="strict">Strict</option>
																<option value="lax">Lax</option>
																<option value="none">None</option>
															</Field>
														</div>
														<div className="col-md-6 mb-3 divide-y">
															<div>
																<label
																	className="row cursor-pointer"
																	htmlFor="stickyHttponly"
																>
																	<span className="col">
																		<T id="upstream.sticky-httponly" />
																	</span>
																	<span className="col-auto">
																		<Field name="stickyHttponly" type="checkbox">
																			{({ field }) => (
																				<span className="form-check form-check-single form-switch">
																					<input
																						{...field}
																						id="stickyHttponly"
																						className={cn(
																							"form-check-input",
																							{
																								"bg-lime":
																									type === "proxy" &&
																									field.checked,
																							},
																						)}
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
																	htmlFor="stickySecure"
																>
																	<span className="col">
																		<T id="upstream.sticky-secure" />
																	</span>
																	<span className="col-auto">
																		<Field name="stickySecure" type="checkbox">
																			{({ field }) => (
																				<span className="form-check form-check-single form-switch">
																					<input
																						{...field}
																						id="stickySecure"
																						className={cn(
																							"form-check-input",
																							{
																								"bg-lime":
																									type === "proxy" &&
																									field.checked,
																							},
																						)}
																						type="checkbox"
																					/>
																				</span>
																			)}
																		</Field>
																	</span>
																</label>
															</div>
														</div>
													</div>
												)}

												<div className="row mt-3">
													<div className="col-md-12 mb-3">
														<GroupField
															labelId="upstream.group"
															datalistId={`group-suggestions-${type}-upstream`}
															suggestions={suggestions}
														/>
													</div>
												</div>
											</div>
											<div className="tab-pane" id="tab-servers">
												<FieldArray name="servers" validateOnChange={false}>
													{({ push, remove: removeServer, replace, swap }) => (
														<>
															{values.servers.map((server, idx) => (
																<div className="border rounded p-2 mb-2" key={idx}>
																	<div className="row g-2">
																		<div className="col-md-6">
																			<Field name={`servers.${idx}.host`}>
																				{({ field }) => (
																					<>
																						<label
																							className="form-label"
																							htmlFor={`servers.${idx}.host`}
																						>
																							<T id="upstream.server.host" />
																						</label>
																						<input
																							id={`servers.${idx}.host`}
																							type="text"
																							className="form-control"
																							placeholder="10.0.0.1, example.com, [::1] or unix:/run/app.sock"
																							required
																							{...field}
																						/>
																					</>
																				)}
																			</Field>
																		</div>
																		<div className="col-md-2">
																			<Field name={`servers.${idx}.port`}>
																				{({ field }) => (
																					<>
																						<label
																							className="form-label"
																							htmlFor={`servers.${idx}.port`}
																						>
																							<T id="upstream.server.port" />
																						</label>
																						<input
																							id={`servers.${idx}.port`}
																							type="number"
																							className="form-control"
																							min={1}
																							max={65535}
																							required={
																								!(
																									server.service ||
																									server.host
																										.toLowerCase()
																										.startsWith(
																											"unix:",
																										)
																								)
																							}
																							disabled={
																								Boolean(
																									server.service,
																								) ||
																								server.host
																									.toLowerCase()
																									.startsWith("unix:")
																							}
																							{...field}
																						/>
																					</>
																				)}
																			</Field>
																		</div>
																		<div className="col-md-4">
																			<Field name={`servers.${idx}.service`}>
																				{({ field }) => (
																					<>
																						<label
																							className="form-label"
																							htmlFor={`servers.${idx}.service`}
																						>
																							<T id="upstream.server.service" />
																						</label>
																						<input
																							id={`servers.${idx}.service`}
																							type="text"
																							className="form-control"
																							pattern="[A-Za-z0-9._\-]*"
																							placeholder="http or _http._tcp"
																							disabled={server.host
																								.toLowerCase()
																								.startsWith("unix:")}
																							{...field}
																						/>
																					</>
																				)}
																			</Field>
																		</div>
																		<div className="col-4 col-md-2">
																			<Field name={`servers.${idx}.weight`}>
																				{({ field }) => (
																					<>
																						<label
																							className="form-label"
																							htmlFor={`servers.${idx}.weight`}
																						>
																							<T id="upstream.server.weight" />
																						</label>
																						<input
																							id={`servers.${idx}.weight`}
																							type="number"
																							className="form-control"
																							min={1}
																							placeholder="1"
																							{...field}
																						/>
																					</>
																				)}
																			</Field>
																		</div>
																		<div className="col-4 col-md-2">
																			<Field name={`servers.${idx}.maxFails`}>
																				{({ field }) => (
																					<>
																						<label
																							className="form-label"
																							htmlFor={`servers.${idx}.maxFails`}
																						>
																							<T id="upstream.server.max-fails" />
																						</label>
																						<input
																							id={`servers.${idx}.maxFails`}
																							type="number"
																							className="form-control"
																							min={0}
																							placeholder="1"
																							{...field}
																						/>
																					</>
																				)}
																			</Field>
																		</div>
																		<div className="col-4 col-md-3">
																			<Field name={`servers.${idx}.failTimeout`}>
																				{({ field }) => (
																					<>
																						<label
																							className="form-label"
																							htmlFor={`servers.${idx}.failTimeout`}
																						>
																							<T id="upstream.server.fail-timeout" />
																						</label>
																						<input
																							id={`servers.${idx}.failTimeout`}
																							type="number"
																							className="form-control"
																							min={0}
																							placeholder="10"
																							{...field}
																						/>
																					</>
																				)}
																			</Field>
																		</div>
																		<div className="col-md-5 d-flex flex-wrap align-items-end gap-3">
																			<label
																				className="form-check mb-2"
																				htmlFor={`servers.${idx}.backup`}
																			>
																				<Field
																					type="checkbox"
																					id={`servers.${idx}.backup`}
																					name={`servers.${idx}.backup`}
																					className="form-check-input"
																					disabled={
																						![
																							"round_robin",
																							"least_conn",
																							"least_time",
																						].includes(values.method)
																					}
																				/>
																				<span className="form-check-label">
																					<T id="upstream.server.backup" />
																				</span>
																			</label>
																			<label
																				className="form-check mb-2"
																				htmlFor={`servers.${idx}.down`}
																			>
																				<Field
																					type="checkbox"
																					id={`servers.${idx}.down`}
																					name={`servers.${idx}.down`}
																					className="form-check-input"
																				/>
																				<span className="form-check-label">
																					<T id="upstream.server.down" />
																				</span>
																			</label>
																			{type === "proxy" && (
																				<label
																					className="form-check mb-2"
																					htmlFor={`servers.${idx}.drain`}
																				>
																					<Field
																						type="checkbox"
																						id={`servers.${idx}.drain`}
																						name={`servers.${idx}.drain`}
																						className="form-check-input"
																						disabled={!values.stickyCookie}
																					/>
																					<span className="form-check-label">
																						<T id="upstream.server.drain" />
																					</span>
																				</label>
																			)}
																			<div className="d-flex gap-1 ms-auto mb-1">
																				{idx > 0 && (
																					<button
																						type="button"
																						title={intl.formatMessage({
																							id: "action.move-up",
																						})}
																						className="btn"
																						onClick={() =>
																							swap(idx - 1, idx)
																						}
																					>
																						<IconArrowUp size={16} />
																					</button>
																				)}
																				{idx < values.servers.length - 1 && (
																					<button
																						type="button"
																						title={intl.formatMessage({
																							id: "action.move-down",
																						})}
																						className="btn"
																						onClick={() =>
																							swap(idx, idx + 1)
																						}
																					>
																						<IconArrowDown size={16} />
																					</button>
																				)}
																				<button
																					type="button"
																					title={intl.formatMessage({
																						id: "action.delete",
																					})}
																					className="btn btn-ghost btn-danger p-0"
																					onClick={() =>
																						values.servers.length === 1
																							? replace(idx, blankServer)
																							: removeServer(idx)
																					}
																				>
																					<IconX size={16} />
																				</button>
																			</div>
																		</div>
																	</div>
																</div>
															))}
															<button
																type="button"
																className="btn btn-sm"
																onClick={() => push(blankServer)}
															>
																<T id="action.add" />
															</button>
														</>
													)}
												</FieldArray>
											</div>
											<div className="tab-pane" id="tab-notes">
												<NotesField />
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

export { showUpstreamModal };
