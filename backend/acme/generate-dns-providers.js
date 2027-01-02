import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";

const codesPattern = /DNS code: (?<codes>.+)/u;
const namePattern = /^Configuration for (?<name>.+)\.$/mu;
const variablePattern = /^ +- "(?<variable>\w+)":\s*(?<description>.*)$/u;

const providers = {};
const disabledProviders = {};
const { codes } = codesPattern.exec(execFileSync("lego", ["dnshelp", "--help"], { encoding: "utf8" })).groups;

for (const code of codes.split(", ")) {
	const help = execFileSync("lego", ["dnshelp", "--code", code], { encoding: "utf8" }).trim();
	const provider = { name: namePattern.exec(help).groups.name, credentials: "", variables: [] };
	for (const line of help.split("\n")) {
		const match = variablePattern.exec(line);
		if (
			[
				"AKAMAI_EDGERC",
				"AKAMAI_EDGERC_SECTION",
				"AWS_SHARED_CREDENTIALS_FILE",
				"AZURE_CLIENT_CERTIFICATE_PATH",
				"DNSUPDATE_TSIG_FILE",
				"DNSUPDATE_TSIG_GSS_KEYTAB_FILE",
				"DNSUPDATE_TSIG_GSS_PASSWORD",
				"DNSUPDATE_TSIG_GSS_REALM",
				"DNSUPDATE_TSIG_GSS_USERNAME",
				"GCE_SERVICE_ACCOUNT_FILE",
				"INFOBLOX_CA_CERTIFICATE",
			].includes(match?.groups.variable)
		) {
			continue;
		}
		if (match) {
			provider.variables.push(match.groups.variable);
			provider.credentials += `# ${match.groups.description}\n${match.groups.variable}=\n`;
		} else {
			provider.credentials += `# ${line}\n`;
		}
	}
	if (["acmedns", "exec", "hyperone", "manual", "oraclecloud", "transip"].includes(code)) {
		disabledProviders[code] = provider;
	} else {
		providers[code] = provider;
	}
}

await writeFile(new URL("dns-providers.json", import.meta.url), `${JSON.stringify(providers, null, "\t")}\n`);
await writeFile(
	new URL("dns-providers.disabled.json", import.meta.url),
	`${JSON.stringify(disabledProviders, null, "\t")}\n`,
);
