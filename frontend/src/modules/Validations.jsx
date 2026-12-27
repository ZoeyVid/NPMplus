import { intl } from "src/locale";

const emailPattern = /@/u;
const domainPattern = /^(?:~\S{0,252}|(?!.*:[0-9]+$)[^\s/\\?#%]{1,253})$/u;
const certificateHttpDomainPattern =
	/^(?:(?:[\p{L}\p{Mn}\p{Mc}\p{Nd}-]+\.)+[\p{L}\p{Mn}\p{Mc}\p{Nd}-]+|\[[0-9a-fA-F:]+\])$/u;
const certificateDnsDomainPattern =
	/^(?![0-9.]+$)(?:\*\.)?(?:[\p{L}\p{Mn}\p{Mc}\p{Nd}-]+\.)+[\p{L}\p{Mn}\p{Mc}\p{Nd}-]+$/u;
const upstreamUrlPattern = /^https?:\/\/(?:(?:[^\s/:]+|\[[0-9a-fA-F:]+\]):[0-9]+|cu_[^\s/:]+|up_[0-9]+)$/u;

const validateString = (value, minLength = 0, maxLength = 0, trim = true) => {
	const { length } = [...(trim ? value.trim() : value)];
	if (minLength && length === 0) {
		return intl.formatMessage({ id: "error.required" });
	}
	if (length < minLength) {
		return intl.formatMessage({ id: "error.min-character-length" }, { min: minLength });
	}
	if (maxLength && length > maxLength) {
		return intl.formatMessage({ id: "error.max-character-length" }, { max: maxLength });
	}
};

const validateNumber = (value, max) => {
	if (Number(value) > max) return intl.formatMessage({ id: "error.maximum" }, { max });
};

const validateEmail = (value) => {
	if (value.length === 0) {
		return intl.formatMessage({ id: "error.required" });
	}
	if (!emailPattern.test(value)) {
		return intl.formatMessage({ id: "error.invalid-email" });
	}
	if (value.length > 255) {
		return intl.formatMessage({ id: "error.max-character-length" }, { max: 255 });
	}
};

const validateDomain = (input, allowWildcards, forCertificate) => {
	const domain = input.trim();
	if (!forCertificate) return domainPattern.test(domain);
	return (
		[...domain].length <= 253 &&
		(allowWildcards ? certificateDnsDomainPattern : certificateHttpDomainPattern).test(domain)
	);
};

const validateDomains = (value, allowWildcards, forCertificate) => {
	const maxDomains = forCertificate ? 25 : 100;

	if (!value?.length) {
		return intl.formatMessage({ id: "error.required" });
	}

	if (value.length > maxDomains) {
		return intl.formatMessage({ id: "error.max-domains" }, { max: maxDomains });
	}

	// validate each domain
	for (const domain of value) {
		if (!validateDomain(domain, allowWildcards, forCertificate)) {
			return intl.formatMessage({ id: "error.invalid-domain" }, { domain });
		}
	}
};

const showTabOfInvalid = ({ currentTarget }) => {
	const field = currentTarget.querySelector(":invalid");
	const pane = field?.closest(".tab-pane:not(.active)");
	if (pane) currentTarget.querySelector(`[data-bs-toggle="tab"][href="#${pane.id}"]`)?.click();
	field?.scrollIntoView({ block: "center" });
};

const validateUpstreamUrl = (value, authRequest) => {
	if (value && !upstreamUrlPattern.test(value)) {
		return intl.formatMessage({ id: "error.invalid-upstream-url" });
	}
	if (authRequest === "voidauth" && value?.startsWith("https://")) {
		return intl.formatMessage({ id: "error.voidauth-upstream-http-only" });
	}
};

const isAdminTarget = (value) => value?.toLowerCase().startsWith("unix:") || value?.includes("$");

const validateAdminTarget = (value, isAdmin, allowed, scheme) => {
	if (!isAdmin && (scheme === "path" || isAdminTarget(value)) && value !== allowed) {
		return intl.formatMessage({ id: "proxy-host.target-admin-only" });
	}
};

export {
	isAdminTarget,
	showTabOfInvalid,
	upstreamUrlPattern,
	validateAdminTarget,
	validateDomain,
	validateDomains,
	validateEmail,
	validateNumber,
	validateString,
	validateUpstreamUrl,
};
