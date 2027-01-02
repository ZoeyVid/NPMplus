import { IconEye, IconEyeOff } from "@tabler/icons-react";
import { ErrorMessage, Field, Form, Formik } from "formik";
import { useState } from "react";
import { updateAuth } from "src/api/backend";
import { Alert, Button, KeepSessionsField, Modal, showModal } from "src/components";
import { intl, T } from "src/locale";
import { validateString } from "src/modules/Validations";
import { showObjectSuccess } from "src/notifications";

const showChangePasswordModal = (id) => {
	showModal(ChangePasswordModal, { id });
};

const ChangePasswordModal = ({ id, remove, close, formRef }) => {
	const [error, setError] = useState(null);
	const [showCurrent, setShowCurrent] = useState(false);
	const [showNew, setShowNew] = useState(false);
	const [showConfirm, setShowConfirm] = useState(false);

	const onSubmit = async (values) => {
		setError(null);
		try {
			await updateAuth(id, values.new, values.current, values.keepSessions);
			showObjectSuccess("user", "updated");
			remove();
		} catch (err) {
			setError(<T id={err.message} />);
		}
	};

	return (
		<Modal backdrop="static">
			<Formik
				innerRef={formRef}
				initialValues={{
					current: "",
					new: "",
					confirm: "",
					keepSessions: false,
				}}
				validate={(values) => {
					if (values.new !== values.confirm) {
						return { confirm: intl.formatMessage({ id: "error.passwords-must-match" }) };
					}
				}}
				onSubmit={onSubmit}
			>
				{() => (
					<Form>
						<Modal.Header>
							<T id="user.change-password" />
						</Modal.Header>
						<div className="modal-body">
							{error && (
								<Alert variant="danger" onClose={() => setError(null)}>
									{error}
								</Alert>
							)}
							<KeepSessionsField />
							<div className="mb-3">
								<Field name="current" validate={(value) => validateString(value, 1, 255, false)}>
									{({ field, meta }) => (
										<div className="input-group input-group-flat">
											<div className="form-floating">
												<input
													id="current"
													type={showCurrent ? "text" : "password"}
													autoComplete="current-password"
													spellCheck={false}
													autoCapitalize="off"
													required
													className={`form-control ${meta.touched && meta.error ? "is-invalid" : ""}`}
													placeholder={intl.formatMessage({
														id: "user.current-password",
													})}
													{...field}
												/>

												<label htmlFor="current">
													<T id="user.current-password" />
												</label>
											</div>
											<span className="input-group-text">
												<button
													type="button"
													title={intl.formatMessage({
														id: showCurrent ? "password.hide" : "password.show",
													})}
													onMouseDown={(e) => e.preventDefault()}
													className="p-0 border-0 bg-transparent text-secondary d-flex align-items-center cursor-pointer"
													onClick={() => setShowCurrent((v) => !v)}
												>
													{showCurrent ? <IconEyeOff size={18} /> : <IconEye size={18} />}
												</button>
											</span>
										</div>
									)}
								</Field>
								<ErrorMessage name="current" component="div" className="invalid-feedback d-block" />
							</div>
							<div className="mb-3">
								<Field name="new" validate={(value) => validateString(value, 8, 255, false)}>
									{({ field, meta }) => (
										<div className="input-group input-group-flat">
											<div className="form-floating">
												<input
													id="new"
													type={showNew ? "text" : "password"}
													autoComplete="new-password"
													spellCheck={false}
													autoCapitalize="off"
													required
													className={`form-control ${meta.touched && meta.error ? "is-invalid" : ""}`}
													placeholder={intl.formatMessage({
														id: "user.new-password",
													})}
													{...field}
												/>

												<label htmlFor="new">
													<T id="user.new-password" />
												</label>
											</div>
											<span className="input-group-text">
												<button
													type="button"
													title={intl.formatMessage({
														id: showNew ? "password.hide" : "password.show",
													})}
													onMouseDown={(e) => e.preventDefault()}
													className="p-0 border-0 bg-transparent text-secondary d-flex align-items-center cursor-pointer"
													onClick={() => setShowNew((v) => !v)}
												>
													{showNew ? <IconEyeOff size={18} /> : <IconEye size={18} />}
												</button>
											</span>
										</div>
									)}
								</Field>
								<ErrorMessage name="new" component="div" className="invalid-feedback d-block" />
							</div>
							<div className="mb-3">
								<Field name="confirm" validate={(value) => validateString(value, 8, 255, false)}>
									{({ field, meta }) => (
										<div className="input-group input-group-flat">
											<div className="form-floating">
												<input
													id="confirm"
													type={showConfirm ? "text" : "password"}
													autoComplete="new-password"
													spellCheck={false}
													autoCapitalize="off"
													required
													className={`form-control ${meta.touched && meta.error ? "is-invalid" : ""}`}
													placeholder={intl.formatMessage({
														id: "user.confirm-password",
													})}
													{...field}
												/>

												<label htmlFor="confirm">
													<T id="user.confirm-password" />
												</label>
											</div>
											<span className="input-group-text">
												<button
													type="button"
													title={intl.formatMessage({
														id: showConfirm ? "password.hide" : "password.show",
													})}
													onMouseDown={(e) => e.preventDefault()}
													className="p-0 border-0 bg-transparent text-secondary d-flex align-items-center cursor-pointer"
													onClick={() => setShowConfirm((v) => !v)}
												>
													{showConfirm ? <IconEyeOff size={18} /> : <IconEye size={18} />}
												</button>
											</span>
										</div>
									)}
								</Field>
								<ErrorMessage name="confirm" component="div" className="invalid-feedback d-block" />
							</div>
						</div>
						<div className="modal-footer">
							<Button onClick={close}>
								<T id="cancel" />
							</Button>
							<Button type="submit" actionType="primary" className="ms-auto">
								<T id="save" />
							</Button>
						</div>
					</Form>
				)}
			</Formik>
		</Modal>
	);
};

export { showChangePasswordModal };
