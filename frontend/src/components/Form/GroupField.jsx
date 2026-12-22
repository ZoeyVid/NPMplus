import { Field } from "formik";
import { T } from "src/locale";

export function GroupField({
	labelId,
	datalistId,
	name = "npmplusGroup",
	suggestions,
	placeholder = "eg: Production, Staging",
}) {
	return (
		<Field name={name}>
			{({ field }) => (
				<div>
					<label className="form-label" htmlFor={name}>
						<T id={labelId} />
					</label>
					<input
						id={name}
						type="text"
						className="form-control"
						maxLength={255}
						placeholder={placeholder}
						list={datalistId}
						{...field}
					/>

					<datalist id={datalistId}>
						{suggestions.map((group) => (
							<option key={group} value={group} />
						))}
					</datalist>
				</div>
			)}
		</Field>
	);
}
