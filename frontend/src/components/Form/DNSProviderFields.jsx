import { IconAlertTriangle } from "@tabler/icons-react";
import { Field, useFormikContext } from "formik";
import Select from "react-select";
import { useDnsProviders } from "src/hooks";
import { intl, T } from "src/locale";
import { selectClassNames } from "src/modules/Select";

export function DNSProviderFields({ showBoundaryBox, currentProvider, disabled }) {
	const { values, setFieldValue } = useFormikContext();
	const { data: dnsProviders, isPending } = useDnsProviders();

	const handleChange = (newValue, _actionMeta) => {
		void setFieldValue("npmplusDnsProvider", newValue?.value);
		void setFieldValue("npmplusDnsProviderCredentials", newValue?.credentials);
	};

	const options = dnsProviders?.map((p) => ({
		value: p.id,
		label: p.name,
		credentials: p.credentials,
	}));

	return (
		<div className={showBoundaryBox ? "py-3 border border-orange border-opacity-10 rounded bg-cyan-lt" : undefined}>
			<p className="text-warning">
				<IconAlertTriangle size={16} className="me-1" />
				<T id="certificates.dns.warning" />
			</p>

			<Field name="npmplusDnsProvider">
				{({ field }) => (
					<div className="row">
						<label htmlFor="dnsProvider" className="form-label">
							<T id="certificates.dns.provider" />
						</label>
						<Select
							unstyled
							classNames={selectClassNames}
							name={field.name}
							inputId="dnsProvider"
							closeMenuOnSelect={true}
							isClearable={false}
							isDisabled={disabled}
							placeholder={intl.formatMessage({
								id: "certificates.dns.provider.placeholder",
							})}
							isLoading={isPending}
							isSearchable
							required
							onChange={handleChange}
							value={
								options?.find((o) => o.value === field.value) ??
								(field.value ? { value: field.value, label: field.value } : null)
							}
							options={options}
						/>
					</div>
				)}
			</Field>

			{values.npmplusDnsProvider ? (
				<>
					{!disabled && (
						<Field name="npmplusDnsProviderCredentials">
							{({ field }) => (
								<div className="mt-3">
									<label htmlFor="dnsProviderCredentials" className="form-label">
										<T id="certificates.dns.credentials" />
									</label>
									<textarea
										className="form-control font-monospace"
										spellCheck={false}
										id="dnsProviderCredentials"
										rows={6}
										placeholder={
											values.npmplusDnsProvider === currentProvider
												? intl.formatMessage({ id: "certificates.dns.credentials-keep" })
												: undefined
										}
										{...field}
									/>

									<div>
										<small className="text-secondary">
											<T id="certificates.dns.credentials-note" />
										</small>
									</div>
									<div>
										<small className="text-danger">
											<T id="certificates.dns.credentials-warning" />
										</small>
									</div>
								</div>
							)}
						</Field>
					)}
					<Field name="npmplusPropagationSeconds">
						{({ field }) => (
							<div className="mt-3">
								<label htmlFor="propagationSeconds" className="form-label">
									<T id="certificates.dns.propagation-seconds" />
								</label>
								<input
									id="propagationSeconds"
									type="number"
									className="form-control"
									min={1}
									max={3600}
									{...field}
									value={field.value ?? ""}
								/>

								<small className="text-secondary">
									<T id="certificates.dns.propagation-seconds-note" />
								</small>
							</div>
						)}
					</Field>
				</>
			) : null}
		</div>
	);
}
