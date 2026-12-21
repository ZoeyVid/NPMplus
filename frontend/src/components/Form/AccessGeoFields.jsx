import cn from "clsx";
import { Field, useFormikContext } from "formik";
import Select from "react-select";
import { currentLocale, intl, T } from "src/locale";
import countryList from "src/modules/country-list.json" with { type: "json" };
import { selectClassNames } from "src/modules/Select";

const countryNames = new Intl.DisplayNames([currentLocale], { type: "region" });

const countryOptions = countryList
	.map((code) => ({ value: code, label: `${countryNames.of(code)} (${code})` }))
	.toSorted((a, b) => a.label.localeCompare(b.label, currentLocale));

export function AccessGeoFields({ disabled }) {
	const { values, setFieldValue } = useFormikContext();

	return (
		<>
			<div className="mb-3">
				<label className="row align-items-center cursor-pointer" htmlFor="npmplusGeoMode">
					<span className="col">
						<T id="access-list.geo.mode" />
					</span>
					<span className="col-auto">
						<Field name="npmplusGeoMode">
							{({ field }) => (
								<select {...field} id="npmplusGeoMode" className="form-select w-auto">
									<option value="allow">
										<T id="access-list.geo.allowlist" />
									</option>
									<option value="deny">
										<T id="access-list.geo.denylist" />
									</option>
								</select>
							)}
						</Field>
					</span>
				</label>
			</div>
			<div className="mb-3">
				<label htmlFor="npmplusGeoCountries" className="form-label">
					<T id="column.countries" />
				</label>
				<Select
					inputId="npmplusGeoCountries"
					unstyled
					classNames={selectClassNames}
					isMulti
					closeMenuOnSelect={false}
					isDisabled={disabled}
					options={countryOptions}
					placeholder={intl.formatMessage({ id: "access-list.geo.countries.placeholder" })}
					value={countryOptions.filter(({ value }) => values.npmplusGeoCountries.includes(value))}
					onChange={(selected) =>
						setFieldValue(
							"npmplusGeoCountries",
							selected.map(({ value }) => value),
						)
					}
				/>
			</div>
			<div className="mb-3">
				<label className="row cursor-pointer" htmlFor="npmplusGeoAllowUnknown">
					<span className="col">
						<T id="access-list.geo.allow-unknown" />
					</span>
					<span className="col-auto">
						<Field name="npmplusGeoAllowUnknown" type="checkbox">
							{({ field }) => (
								<span className="form-check form-check-single form-switch">
									<input
										{...field}
										id="npmplusGeoAllowUnknown"
										className={cn("form-check-input", { "bg-cyan": field.checked })}
										type="checkbox"
									/>
								</span>
							)}
						</Field>
					</span>
				</label>
			</div>
			<div>
				<label className="row align-items-center cursor-pointer" htmlFor="npmplusGeoStatus">
					<span className="col">
						<T id="access-list.geo.status" />
					</span>
					<span className="col-auto">
						<Field name="npmplusGeoStatus">
							{({ field }) => (
								<select
									{...field}
									id="npmplusGeoStatus"
									className="form-select w-auto"
									onChange={(e) => setFieldValue(field.name, Number(e.target.value))}
								>
									<option value={403}>
										<T id="access-list.geo.status.403" />
									</option>
									<option value={444}>
										<T id="access-list.geo.status.444" />
									</option>
								</select>
							)}
						</Field>
					</span>
				</label>
			</div>
		</>
	);
}
