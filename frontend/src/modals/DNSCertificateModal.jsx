import cn from "clsx";
import { Field, Form, Formik } from "formik";
import { useState } from "react";
import { createCertificate, updateCertificate } from "src/api/backend";
import {
	Alert,
	Button,
	CodeBlock,
	DNSProviderFields,
	DomainNamesField,
	Loading,
	Modal,
	showModal,
} from "src/components";
import { useCertificate, useUser } from "src/hooks";
import { T } from "src/locale";
import { hasPermission } from "src/modules/Permissions";
import { showObjectSuccess } from "src/notifications";

const showDNSCertificateModal = (id) => {
	showModal(DNSCertificateModal, { id });
};

const DNSCertificateModal = ({ id, remove, close, formRef }) => {
	const { data, isPending, error } = useCertificate(id);
	const { data: currentUser } = useUser("me");
	const canManage = hasPermission("certificates", "manage", currentUser?.permissions, currentUser?.npmplusIsAdmin);
	const [errorMsg, setErrorMsg] = useState(null);

	const onSubmit = async (values) => {
		setErrorMsg(null);

		const payload = {
			id: id === "new" ? undefined : id,
			provider: id === "new" ? "acme" : undefined,
			...values,
			npmplusDnsProviderCredentials: values.npmplusDnsProviderCredentials || undefined,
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

	return (
		<Modal backdrop={canManage && "static"}>
			<Modal.Header>
				<T id={id !== "new" ? "object.edit" : "object.add"} tData={{ object: "acme-via-dns" }} />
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
						npmplusDnsProvider: data.npmplusDnsProvider,
						npmplusDnsProviderCredentials: "",
						npmplusPropagationSeconds: data.npmplusPropagationSeconds ?? "",
						npmplusReuseKey: data.npmplusReuseKey,
					}}
					onSubmit={onSubmit}
				>
					{({ dirty }) => (
						<Form>
							<div className="modal-body p-0">
								{errorMsg && (
									<Alert variant="danger" onClose={() => setErrorMsg(null)}>
										{errorMsg}
									</Alert>
								)}
								<div className="card m-0 border-0">
									<fieldset className="card-body" disabled={!canManage}>
										<DomainNamesField
											disabled={!canManage}
											isWildcardPermitted
											dnsProviderWildcardSupported
											forCertificate
										/>
										<DNSProviderFields
											disabled={!canManage}
											currentProvider={data.npmplusDnsProvider}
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
								</div>
							</div>
							<div className="modal-footer">
								<Button onClick={close}>
									<T id={canManage ? "cancel" : "action.close"} />
								</Button>
								{canManage && (
									<Button type="submit" color="pink" className="ms-auto">
										<T
											id={
												id !== "new" && (dirty || Date.parse(data.expiresOn) < Date.now())
													? "save-and-renew"
													: "save"
											}
										/>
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

export { showDNSCertificateModal };
