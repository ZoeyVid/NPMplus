import { IconAlertTriangle } from "@tabler/icons-react";
import cn from "clsx";
import { ErrorMessage, Field, Form, Formik } from "formik";
import { useState } from "react";
import {
	createCertificate,
	deleteCertificate,
	updateCertificate,
	uploadCertificate,
	validateCertificate,
} from "src/api/backend";
import { Alert, Button, Loading, Modal, showModal } from "src/components";
import { useCertificate, useUser } from "src/hooks";
import { T } from "src/locale";
import { hasPermission } from "src/modules/Permissions";
import { validateString } from "src/modules/Validations";
import { showObjectSuccess } from "src/notifications";

const showCustomCertificateModal = (id, provider) => {
	showModal(CustomCertificateModal, { id, provider });
};

const CustomCertificateModal = ({ id, remove, close, formRef, provider = "other" }) => {
	const { data, isPending, error } = useCertificate(id);
	const { data: currentUser } = useUser("me");
	const canManage = hasPermission("certificates", "manage", currentUser?.permissions, currentUser?.npmplusIsAdmin);
	const [errorMsg, setErrorMsg] = useState(null);
	const isEdit = id !== "new";
	const isMtls = (isEdit ? data?.provider : provider) === "mtls";

	const onSubmit = async (values) => {
		setErrorMsg(null);

		try {
			const { niceName, certificate, certificateKey } = values;
			const formData = new FormData();

			formData.append("certificate", certificate);
			if (!isMtls) {
				formData.append("certificate_key", certificateKey);
			}

			if (isEdit) {
				if (niceName !== data.niceName) await updateCertificate({ id, niceName });
				// Upload the certificates to the exiting certificate
				if (certificate || certificateKey) await uploadCertificate(id, formData);
			} else {
				// Validate
				await validateCertificate(formData);

				// Create certificate with the specified provider
				const newCert = await createCertificate({
					niceName,
					provider,
				});

				// Upload the certificates to the created certificate
				try {
					await uploadCertificate(newCert.id, formData);
				} catch (err) {
					await deleteCertificate(newCert.id);
					throw err;
				}
			}

			// Success
			showObjectSuccess("certificate", "saved");
			remove();
		} catch (err) {
			setErrorMsg(<T id={err.message} />);
		}
	};

	return (
		<Modal backdrop={canManage && "static"}>
			<Modal.Header>
				<T id={isEdit ? "object.edit" : "object.add"} tData={{ object: "certificates.custom" }} />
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
						niceName: data.niceName,

						certificate: null,
						certificateKey: null,
					}}
					onSubmit={onSubmit}
				>
					{() => (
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
											<T id="certificates.custom.warning" />
										</p>
										<Field name="niceName" validate={(value) => validateString(value, 1, 255)}>
											{({ field, meta }) => (
												<div className="mb-3">
													<label htmlFor="niceName" className="form-label">
														<T id="column.name" />
													</label>
													<input
														id="niceName"
														type="text"
														required
														autoComplete="off"
														className={cn("form-control", {
															"is-invalid": meta.touched && meta.error,
														})}
														{...field}
													/>

													<ErrorMessage
														name="niceName"
														component="div"
														className="invalid-feedback"
													/>
												</div>
											)}
										</Field>
										<Field name="certificate">
											{({ field, form }) => (
												<div className="mb-3">
													<label htmlFor="certificate" className="form-label">
														<T id="certificate.custom-certificate" />
													</label>
													<input
														id="certificate"
														type="file"
														required={!isEdit}
														autoComplete="off"
														className="form-control"
														onChange={(event) => {
															form.setFieldValue(
																field.name,
																event.currentTarget.files[0],
															);
														}}
													/>
												</div>
											)}
										</Field>
										{!isMtls && (
											<Field name="certificateKey">
												{({ field, form }) => (
													<div className="mb-3">
														<label htmlFor="certificateKey" className="form-label">
															<T id="certificate.custom-certificate-key" />
														</label>
														<input
															id="certificateKey"
															type="file"
															required={!isEdit}
															autoComplete="off"
															className="form-control"
															onChange={(event) => {
																form.setFieldValue(
																	field.name,
																	event.currentTarget.files[0],
																);
															}}
														/>
													</div>
												)}
											</Field>
										)}
									</fieldset>
								</div>
							</div>
							<div className="modal-footer">
								<Button onClick={close}>
									<T id={canManage ? "cancel" : "action.close"} />
								</Button>
								{canManage && (
									<Button type="submit" color="pink" className="ms-auto">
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

export { showCustomCertificateModal };
