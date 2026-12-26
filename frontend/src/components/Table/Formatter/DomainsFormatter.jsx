import cn from "clsx";
import { formatDateTime, T } from "src/locale";

const nonLinkableDomain = /^[~.]|\*/u;

const DomainLink = ({ domain, color, ssl, provider }) => {
	const className = cn("badge", color ? `bg-${color}-lt` : null, "font-monospace mw-100");
	if (provider === "mtls" || nonLinkableDomain.test(domain)) {
		return (
			<span className={className} title={domain}>
				<span className="text-truncate">{domain}</span>
			</span>
		);
	}
	return (
		<a
			href={`${ssl ? "https" : "http"}://${domain}`}
			target="_blank"
			rel="noopener"
			className={className}
			title={domain}
		>
			<span className="text-truncate">{domain}</span>
		</a>
	);
};

export function DomainsFormatter({ domains, createdOn, niceName, provider, color, ssl }) {
	const elms = [];

	if (domains.length === 0 && !niceName) {
		elms.push(
			<span key="nice-name" className="badge bg-danger-lt">
				<T id="unknown" />
			</span>,
		);
	}
	if (niceName && provider !== "acme") {
		elms.push(
			<span key="nice-name" className="badge bg-info-lt mw-100" title={niceName}>
				<span className="text-truncate">{niceName}</span>
			</span>,
		);
	}

	elms.push(
		...domains.map((domain) => (
			<DomainLink key={domain} domain={domain} color={color} ssl={ssl} provider={provider} />
		)),
	);

	return (
		<div className="flex-fill">
			<div className="d-grid grid-cols-1">
				<div className="badges-list font-weight-medium">{elms}</div>
			</div>
			<div className="text-secondary small text-nowrap mt-1">
				<T id="created-on" data={{ date: formatDateTime(createdOn) }} />
			</div>
		</div>
	);
}
