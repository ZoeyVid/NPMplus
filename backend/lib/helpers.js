import { readFile } from "node:fs/promises";
import { domainToASCII } from "node:url";
import { ref } from "objection";
import { isPostgres } from "./config.js";

const localDateTimePattern = /^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}$/u;

const convertIntFieldsToBool = (obj, fields) => {
	for (const field of fields) {
		if (obj[field] !== undefined) obj[field] = obj[field] === 1;
	}
	return obj;
};

const convertBoolFieldsToInt = (obj, fields) => {
	for (const field of fields) {
		if (obj[field] !== undefined) obj[field] = obj[field] ? 1 : 0;
	}
	return obj;
};

const certificateFields = [
	"npmplus_reuse_key",
	"npmplus_dns_provider",
	"npmplus_dns_provider_credentials",
	"npmplus_propagation_seconds",
];

const pickCertificateFields = (obj) =>
	Object.fromEntries(Object.entries(obj).filter(([key]) => certificateFields.includes(key)));

const removeCertificateFields = (obj) =>
	Object.fromEntries(Object.entries(obj).filter(([key]) => !certificateFields.includes(key)));

const jsonReplacer = (key, value) => {
	if (["npmplus_revoked_sessions", "npmplus_token_valid_after"].includes(key)) return;
	if (typeof value !== "string") return value;
	if (key === "password") return "";
	if (
		[
			"certificate",
			"certificate_key",
			"dns_provider_credentials",
			"npmplus_dns_provider_credentials",
			"hint",
		].includes(key)
	) {
		return;
	}
	if (["created_on", "modified_on", "expires_on"].includes(key) && localDateTimePattern.test(value)) {
		return new Date(`${value.replace(" ", "T")}Z`).toISOString();
	}
	return value;
};

/**
 * Casts a column to json if using postgres
 *
 * @param {string} colName
 * @returns {string|Objection.ReferenceBuilder}
 */
const castJsonIfNeed = (colName) => (isPostgres() ? ref(colName).castText() : colName);

const readSecret = async (name) => {
	if (process.env[name]) return process.env[name];
	if (process.env[`${name}_FILE`]) return (await readFile(process.env[`${name}_FILE`], "utf8")).trim();
};

const toAsciiDomain = (domain) => (domain.startsWith("~") ? domain : domainToASCII(domain) || domain);

const hasDuplicateDomains = (domains) =>
	new Set(domains.map((domain) => toAsciiDomain(domain).toLowerCase())).size !== domains.length;

export {
	castJsonIfNeed,
	convertBoolFieldsToInt,
	convertIntFieldsToBool,
	hasDuplicateDomains,
	jsonReplacer,
	pickCertificateFields,
	readSecret,
	removeCertificateFields,
	toAsciiDomain,
};
