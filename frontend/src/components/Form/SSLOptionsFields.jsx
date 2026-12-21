import cn from "clsx";
import { Field, useFormikContext } from "formik";
import { useEffect, useState } from "react";
import { DNSProviderFields, DomainNamesField } from "src/components";
import { T } from "src/locale";

export function SSLOptionsFields({ forHttp = true, forProxyHost, color }) {
	const { values: v, setFieldValue } = useFormikContext();

	const newCertificate = v?.certificateId === "new";
	const hasCertificate = newCertificate || Number.isInteger(v?.certificateId);
	const {
		sslForced,
		npmplusHttp3Support,
		hstsEnabled,
		hstsSubdomains,
		npmplusReuseKey: reuseKey,
		npmplusMtlsCertificateId,
		npmplusMtlsVerifyClientOptional,
		npmplusMtlsBypassAuthRequest,
	} = v;
	const [dnsChallenge, setDnsChallenge] = useState(!forHttp || Boolean(v.npmplusDnsProvider));

	const mtlsBypassAuthRequestPossible =
		npmplusMtlsVerifyClientOptional &&
		[v, ...(v.locations ?? [])].some(
			({ npmplusAuthRequest = "none" }) => !["none", "global"].includes(npmplusAuthRequest),
		);
	const mtlsRequired = npmplusMtlsCertificateId > 0 && !npmplusMtlsVerifyClientOptional;

	useEffect(() => {
		if (forHttp && mtlsRequired && !sslForced) void setFieldValue("sslForced", true);
		if (npmplusMtlsBypassAuthRequest && !mtlsBypassAuthRequestPossible) {
			void setFieldValue("npmplusMtlsBypassAuthRequest", false);
		}
	});

	const handleDnsChallengeChange = (e) => {
		setDnsChallenge(e.target.checked);
		if (!e.target.checked) {
			void setFieldValue("npmplusDnsProvider", undefined);
			void setFieldValue("npmplusDnsProviderCredentials", undefined);
			void setFieldValue("npmplusPropagationSeconds", undefined);
		}
	};

	const handleToggleChange = (e, fieldName) => {
		void setFieldValue(fieldName, e.target.checked);
		if (fieldName === "sslForced" && !e.target.checked) {
			void setFieldValue("hstsEnabled", false);
			void setFieldValue("hstsSubdomains", false);
		}
		if (fieldName === "hstsEnabled" && !e.target.checked) {
			void setFieldValue("hstsSubdomains", false);
		}
	};

	const toggleEnabled = cn("form-check-input", color);

	const getHttpOptions = () => (
		<div>
			<div className="row">
				<div className="col-6">
					<Field name="sslForced">
						{({ field }) => (
							<label className="form-check form-switch mt-1">
								<input
									className={sslForced ? toggleEnabled : "form-check-input"}
									type="checkbox"
									checked={sslForced}
									onChange={(e) => handleToggleChange(e, field.name)}
									disabled={!hasCertificate || mtlsRequired}
								/>

								<span className="form-check-label">
									<T id="domains.force-ssl" />
								</span>
							</label>
						)}
					</Field>
				</div>
				<div className="col-6">
					<Field name="npmplusHttp3Support">
						{({ field }) => (
							<label className="form-check form-switch mt-1">
								<input
									className={npmplusHttp3Support ? toggleEnabled : "form-check-input"}
									type="checkbox"
									checked={npmplusHttp3Support}
									onChange={(e) => handleToggleChange(e, field.name)}
									disabled={!hasCertificate}
								/>

								<span className="form-check-label">
									<T id="domains.http3-support" />
								</span>
							</label>
						)}
					</Field>
				</div>
			</div>
			<div className="row">
				<div className="col-6">
					<Field name="hstsEnabled">
						{({ field }) => (
							<label className="form-check form-switch mt-1">
								<input
									className={hstsEnabled ? toggleEnabled : "form-check-input"}
									type="checkbox"
									checked={hstsEnabled}
									onChange={(e) => handleToggleChange(e, field.name)}
									disabled={!hasCertificate || !sslForced || v.certificateId === 0}
								/>

								<span className="form-check-label">
									<T id="host.flags.hsts-enabled" />
								</span>
							</label>
						)}
					</Field>
				</div>
				<div className="col-6">
					<Field name="hstsSubdomains">
						{({ field }) => (
							<label className="form-check form-switch mt-1">
								<input
									className={hstsSubdomains ? toggleEnabled : "form-check-input"}
									type="checkbox"
									checked={hstsSubdomains}
									onChange={(e) => handleToggleChange(e, field.name)}
									disabled={!hasCertificate || !hstsEnabled}
								/>

								<span className="form-check-label">
									<T id="host.flags.hsts-subdomains" />
								</span>
							</label>
						)}
					</Field>
				</div>
			</div>
		</div>
	);

	return (
		<div>
			<div className="row">
				<div className="col-6">
					<Field name="npmplusMtlsVerifyClientOptional">
						{({ field }) => (
							<label className="form-check form-switch mt-1">
								<input
									className={npmplusMtlsVerifyClientOptional ? toggleEnabled : "form-check-input"}
									type="checkbox"
									checked={npmplusMtlsVerifyClientOptional}
									onChange={(e) => handleToggleChange(e, field.name)}
									disabled={!(hasCertificate && npmplusMtlsCertificateId > 0)}
								/>

								<span className="form-check-label">
									<T id="domains.mtls-verify-client-optional" />
								</span>
							</label>
						)}
					</Field>
				</div>
				{forProxyHost ? (
					<div className="col-6">
						<Field name="npmplusMtlsBypassAuthRequest">
							{({ field }) => (
								<label className="form-check form-switch mt-1">
									<input
										className={
											npmplusMtlsBypassAuthRequest === true && mtlsBypassAuthRequestPossible
												? toggleEnabled
												: "form-check-input"
										}
										type="checkbox"
										checked={npmplusMtlsBypassAuthRequest === true && mtlsBypassAuthRequestPossible}
										onChange={(e) => handleToggleChange(e, field.name)}
										disabled={!mtlsBypassAuthRequestPossible}
									/>

									<span className="form-check-label">
										<T id="domains.mtls-bypass-auth-request" />
									</span>
								</label>
							)}
						</Field>
					</div>
				) : null}
			</div>
			{forHttp ? getHttpOptions() : null}
			{newCertificate ? (
				<div className="row">
					<div className="col-6">
						<Field name="npmplusReuseKey">
							{({ field }) => (
								<label className="form-check form-switch mt-1">
									<input
										className={reuseKey ? toggleEnabled : "form-check-input"}
										type="checkbox"
										checked={Boolean(reuseKey)}
										onChange={(e) => handleToggleChange(e, field.name)}
									/>

									<span className="form-check-label">
										<T id="domains.reuse-key" />
									</span>
								</label>
							)}
						</Field>
					</div>
					<div className="col-6">
						<label className="form-check form-switch mt-1">
							<input
								className={dnsChallenge ? toggleEnabled : "form-check-input"}
								type="checkbox"
								checked={dnsChallenge}
								onChange={handleDnsChallengeChange}
								disabled={!forHttp}
							/>

							<span className="form-check-label">
								<T id="domains.use-dns" />
							</span>
						</label>
					</div>
					{forHttp ? null : (
						<DomainNamesField isWildcardPermitted dnsProviderWildcardSupported forCertificate />
					)}
					{dnsChallenge ? <DNSProviderFields showBoundaryBox /> : null}
				</div>
			) : null}
		</div>
	);
}
