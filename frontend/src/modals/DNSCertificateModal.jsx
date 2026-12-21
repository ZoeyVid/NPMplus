import cn from "clsx";
import { Field, Form, Formik } from "formik";
import { useState } from "react";
import { createCertificate } from "src/api/backend";
import { Alert, Button, CodeBlock, DNSProviderFields, DomainNamesField, Modal, showModal } from "src/components";
import { T } from "src/locale";
import { showObjectSuccess } from "src/notifications";

const showDNSCertificateModal = () => {
	showModal(DNSCertificateModal);
};

const DNSCertificateModal = ({ remove, close, formRef }) => {
	const [errorMsg, setErrorMsg] = useState(null);

	const onSubmit = async (values) => {
		setErrorMsg(null);

		try {
			await createCertificate(values);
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
		<Modal backdrop="static">
			<Formik
				innerRef={formRef}
				initialValues={{
					domainNames: [],
					provider: "letsencrypt",
					npmplusReuseKey: false,
				}}
				onSubmit={onSubmit}
			>
				{() => (
					<Form>
						<Modal.Header>
							<T id="object.add" tData={{ object: "lets-encrypt-via-dns" }} />
						</Modal.Header>
						<div className="modal-body p-0">
							{errorMsg && (
								<Alert variant="danger" onClose={() => setErrorMsg(null)}>
									{errorMsg}
								</Alert>
							)}
							<div className="card m-0 border-0">
								<div className="card-body">
									<DomainNamesField isWildcardPermitted dnsProviderWildcardSupported forCertificate />
									<DNSProviderFields />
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
								</div>
							</div>
						</div>
						<div className="modal-footer">
							<Button onClick={close}>
								<T id="cancel" />
							</Button>
							<Button type="submit" color="pink" className="ms-auto">
								<T id="save" />
							</Button>
						</div>
					</Form>
				)}
			</Formik>
		</Modal>
	);
};

export { showDNSCertificateModal };
