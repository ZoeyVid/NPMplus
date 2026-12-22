import { Field } from "formik";
import { T } from "src/locale";

export function NotesField() {
	return (
		<>
			<label className="form-label" htmlFor="npmplusNotes">
				<T id="notes" />
			</label>
			<Field
				as="textarea"
				id="npmplusNotes"
				name="npmplusNotes"
				className="form-control"
				rows={12}
				maxLength={10000}
			/>
		</>
	);
}
