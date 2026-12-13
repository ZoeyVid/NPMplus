import { Field } from "formik";
import { Alert } from "react-bootstrap";
import { T } from "src/locale";

export function KeepSessionsField() {
	return (
		<Field name="keepSessions" type="checkbox">
			{({ field }) => (
				<>
					<label className="form-check form-switch mb-3">
						<input {...field} className="form-check-input" type="checkbox" />
						<span className="form-check-label">
							<T id="keep-sessions" />
						</span>
					</label>
					<Alert variant="warning">
						<T id={field.checked ? "keep-sessions.warning" : "logout-other-devices"} />
					</Alert>
				</>
			)}
		</Field>
	);
}
