import cn from "clsx";
import { DateFormatter, Popover } from "src/components";
import { T } from "src/locale";

export const providerTranslations = {
	acme: "acme",
	other: "certificates.custom",
	mtls: "mtls-certificate",
};

const CertificateDetails = ({ certificate }) => (
	<>
		<strong>
			<T id="column.name" />
		</strong>
		<div className="ms-1 mb-2">
			{certificate.provider !== "acme" && certificate.niceName && <div>{certificate.niceName}</div>}
			{certificate.domainNames.join(", ")}
		</div>
		<strong>
			<T id="column.provider" />
		</strong>
		<div className="ms-1 mb-2">
			<T id={providerTranslations[certificate.provider]} />
			{certificate.npmplusDnsProvider && <> &ndash; {certificate.npmplusDnsProvider}</>}
		</div>
		<strong>
			<T id="column.expires" />
		</strong>
		<div className="ms-1 mb-2">
			<DateFormatter value={certificate.expiresOn} />
		</div>
		<strong>ID</strong>
		<div className="ms-1">{certificate.id}</div>
	</>
);

export function CertificateFormatter({ certificate, certificateId, mtlsCertificate, mtlsVerifyClientOptional }) {
	if (!certificate && (certificateId !== 0 || !mtlsCertificate)) {
		return (
			<span className="text-nowrap">
				<T id={certificateId === 0 ? "certificate.dummy.title" : "no-tls"} />
			</span>
		);
	}

	return (
		<Popover
			placement="bottom"
			content={
				<>
					{certificate && <CertificateDetails certificate={certificate} />}
					{certificate && mtlsCertificate && <hr className="my-2" />}
					{mtlsCertificate && <CertificateDetails certificate={mtlsCertificate} />}
				</>
			}
		>
			<button type="button" className="p-0 border-0 bg-transparent text-reset text-start text-nowrap">
				<span className={cn({ "text-danger": Date.parse(certificate?.expiresOn) < Date.now() })}>
					<T id={certificate ? providerTranslations[certificate.provider] : "certificate.dummy.title"} />
				</span>
				{mtlsCertificate && (
					<div
						className={cn(
							"small",
							Date.parse(mtlsCertificate.expiresOn) < Date.now() ? "text-danger" : "text-secondary",
						)}
					>
						{mtlsVerifyClientOptional ? <T id="mtls-optional" /> : "mTLS"}
					</div>
				)}
			</button>
		</Popover>
	);
}
