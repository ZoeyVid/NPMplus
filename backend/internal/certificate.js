import { createPrivateKey, X509Certificate } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { domainToASCII } from "node:url";
import { isDeepStrictEqual, parseEnv } from "node:util";
import { zipSync } from "fflate";
import dnsProviders from "../acme/dns-providers.json" with { type: "json" };
import error from "../lib/error.js";
import { certificateFields, hasDuplicateDomains } from "../lib/helpers.js";
import utils from "../lib/utils.js";
import { ssl as logger } from "../logger.js";
import certificateModel from "../models/certificate.js";
import deadHostModel from "../models/dead_host.js";
import proxyHostModel from "../models/proxy_host.js";
import redirectionHostModel from "../models/redirection_host.js";
import streamModel from "../models/stream.js";
import pjson from "../package.json" with { type: "json" };
import commonSchema from "../schema/common.json" with { type: "json" };
import internalAuditLog from "./audit-log.js";
import internalNginx from "./nginx.js";

const cnPattern = /\bCN=(?<cn>[^\n]+)/iu;
const certificatePattern = /-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----\s*/gu;

const getNiceName = (domainNames) => {
	const niceName = domainNames.join(", ");
	if (niceName.length <= 255) return niceName;
	const shown = [];
	for (const domain of domainNames) {
		if ([...shown, domain, "..."].join(", ").length > 255) break;
		shown.push(domain);
	}
	return [...shown, "..."].join(", ");
};

const domainPatterns = {
	dns: new RegExp(commonSchema.properties.domain_names_dns.items.pattern, "u"),
	http: new RegExp(commonSchema.properties.domain_names_http.items.pattern, "u"),
};

const checkDomainNames = ({ domain_names, npmplus_dns_provider }) => {
	const challenge = npmplus_dns_provider ? "dns" : "http";
	for (const domain of domain_names) {
		if (!domainPatterns[challenge].test(domain)) {
			throw new error.ValidationError(`${domain} can't be used with the ${challenge} challenge`);
		}
	}
	if (hasDuplicateDomains(domain_names)) throw new error.ValidationError("Domain names need to be unique");
};

const acmeRequests = new Set();

const internalCertificate = {
	allowedSslFiles: ["certificate", "certificate_key"],
	intervalTimeout: 1000 * 60 * 60 * Number.parseInt(process.env.ACME_RUN_INTERVAL, 10),
	interval: null,
	intervalProcessing: false,

	initTimer: () => {
		if (internalCertificate.interval) return;
		logger.info("ACME Renewal Timer initialized");
		internalCertificate.interval = setInterval(
			internalCertificate.processExpiringHosts,
			internalCertificate.intervalTimeout,
		);
		// And do this now as well
		void internalCertificate.processExpiringHosts();
	},

	/**
	 * Triggered by a timer, this will check for expiring hosts and renew their tls certs if required
	 */
	processExpiringHosts: async () => {
		if (internalCertificate.intervalProcessing) {
			return;
		}

		internalCertificate.intervalProcessing = true;
		logger.info("Renewing ACME TLS certs close to expiry...");

		try {
			for (const { id } of await certificateModel.query().where("provider", "acme").select("id")) {
				try {
					const certificate = await certificateModel.query().findById(id);
					if (!certificate) continue;
					await certificateModel
						.query()
						.where("id", id)
						.patch(await internalCertificate.requestAcme(certificate));
				} catch (err) {
					// Don't want to stop the train here, just log the error
					logger.error(`Cert #${id} could not be renewed: ${err.message}`);
				}
			}

			await utils.execFile("dummycert.sh");
			await internalNginx.reload();
			logger.info("Renew Complete");
		} catch (err) {
			logger.error(err);
		} finally {
			internalCertificate.intervalProcessing = false;
		}
	},

	/**
	 * @param   {Access}  access
	 * @param   {Object}  data
	 * @returns {Promise}
	 */
	create: async (access, data) => {
		access.can("certificates:manage");
		data.owner_user_id = access.token.getUserId(1);

		if (data.provider !== "acme" && certificateFields.some((key) => key in data)) {
			throw new error.ValidationError("DNS challenge and reuse key require an ACME certificate");
		}

		if (!data.npmplus_dns_provider) {
			delete data.npmplus_dns_provider_credentials;
			delete data.npmplus_propagation_seconds;
		}

		const propagationSeconds = data.npmplus_propagation_seconds ?? null;
		if (
			propagationSeconds !== null &&
			(!Number.isInteger(propagationSeconds) || propagationSeconds < 1 || propagationSeconds > 3600)
		) {
			throw new error.ValidationError("DNS propagation seconds need to be empty or between 1 and 3600");
		}

		if (data.provider === "acme") {
			if (!data.domain_names?.length || data.domain_names.length > 25) {
				throw new error.ValidationError("ACME certificates need between 1 and 25 domain names");
			}
			checkDomainNames(data);
			data.nice_name = getNiceName(data.domain_names);
			data.npmplus_acme_server = process.env.ACME_SERVER;
		} else if (!data.nice_name || data.domain_names !== undefined) {
			throw new error.ValidationError("Custom and mTLS certificates need a name and no domain names");
		}

		// this command really should clean up and delete the cert if it can't fully succeed
		const certificate = await certificateModel.query().insertAndFetch(data);

		try {
			if (certificate.provider === "acme") {
				// Request a new Cert. Let the fun begin.
				logger.info(
					`Requesting ACME certificates for Cert #${certificate.id}: ${certificate.domain_names.join(", ")}`,
				);
				const savedRow = await certificateModel
					.query()
					.patchAndFetchById(certificate.id, await internalCertificate.requestAcme(certificate));

				await internalCertificate.addCreatedAuditLog(access, savedRow);

				return savedRow;
			}
		} catch (err) {
			// Delete the certificate here. This is a hard delete, since it never existed properly
			await certificateModel.query().deleteById(certificate.id);
			await internalCertificate.removeAcmeFiles(certificate.id);
			throw err;
		}

		const savedRow = await internalCertificate.get(access, { id: certificate.id });

		// Add to audit log
		await internalCertificate.addCreatedAuditLog(access, savedRow);

		return savedRow;
	},

	addCreatedAuditLog: async (access, meta) => {
		await internalAuditLog.add(access, {
			action: "created",
			object_type: "certificate",
			meta,
		});
	},

	/**
	 * @param  {Access}  access
	 * @param  {Object}  data
	 * @param  {Number}  data.id
	 * @return {Promise}
	 */
	update: async (access, data) => {
		access.can("certificates:manage");
		const row = await internalCertificate.get(access, { id: data.id });
		const isRequesting = acmeRequests.has(row.id);
		const savedAt = new Date().toISOString().slice(0, 19).replace("T", " ");

		if (row.provider === "acme" && !(data.npmplus_dns_provider ?? row.npmplus_dns_provider)) {
			data.npmplus_dns_provider_credentials = "";
			data.npmplus_propagation_seconds = null;
		}

		if (row.provider === "acme") data.nice_name = getNiceName(data.domain_names ?? row.domain_names);

		for (const key of Object.keys(data)) if (isDeepStrictEqual(data[key], row[key])) delete data[key];

		if (["domain_names", ...certificateFields].some((key) => key in data)) {
			if (row.provider !== "acme") {
				throw new error.ValidationError(
					"Domain names, DNS challenge and reuse key require an ACME certificate",
				);
			}
			if (isRequesting) throw new error.ValidationError("Certificate is currently being requested or renewed");

			checkDomainNames({ ...row, ...data });
			data.expires_on = savedAt;
		}

		const savedRow = await certificateModel.query().patchAndFetchById(row.id, data);

		// Add to audit log
		await internalAuditLog.add(access, {
			action: "updated",
			object_type: "certificate",
			meta: savedRow,
		});

		if (
			row.provider !== "acme" ||
			isRequesting ||
			(await certificateModel.query().where("id", row.id).andWhere("expires_on", "<=", savedAt).resultSize()) ===
				0
		) {
			return savedRow;
		}

		logger.info(`Renewing ACME certificates for Cert #${row.id}: ${savedRow.domain_names.join(", ")}`);
		const renewedRow = await certificateModel
			.query()
			.patchAndFetchById(row.id, await internalCertificate.requestAcme(savedRow, true));
		await internalNginx.reload();
		return renewedRow;
	},

	/**
	 * @param  {Access}   access
	 * @param  {Object}   data
	 * @param  {Number}   data.id
	 * @return {Promise}
	 */
	get: async (access, data) => {
		access.can("certificates:view");
		const query = certificateModel.query().where("id", data.id).first();

		if (access.visibility !== "all") {
			query.andWhere("owner_user_id", access.token.getUserId(1));
		}

		const row = await query;
		if (!row?.id) {
			throw new error.ItemNotFoundError(data.id);
		}
		if (data.mtls !== undefined && (row.provider === "mtls") !== data.mtls) {
			throw new error.ValidationError(
				`Certificate #${row.id} ${data.mtls ? "is not an mTLS certificate" : "is an mTLS certificate"}`,
			);
		}
		if (data.mtls !== undefined && !existsSync(internalCertificate.getCertFile(row))) {
			throw new error.ValidationError(`Certificate #${row.id} has no certificate files`);
		}

		return row;
	},

	/**
	 * @param   {Access}  access
	 * @param   {Object}  data
	 * @param   {Number}  data.id
	 * @returns {Promise}
	 */
	download: async (access, data, dir) => {
		access.can("certificates:manage");
		const certificate = await internalCertificate.get(access, data);

		let zipDirectory;
		let fileNames;
		if (certificate.provider === "acme") {
			zipDirectory = "/data/tls/acme/certificates";
			fileNames = [`npm-${data.id}.crt`, `npm-${data.id}.key`];
		} else if (certificate.provider === "mtls") {
			const mtlsFile = internalCertificate.getCertFile(certificate);
			zipDirectory = path.dirname(mtlsFile);
			fileNames = [path.basename(mtlsFile)];
		} else {
			zipDirectory = "/data/tls/custom";
			fileNames = [`npm-${data.id}.crt`, `npm-${data.id}.key`];
		}

		try {
			await stat(zipDirectory);
		} catch (err) {
			throw new error.ItemNotFoundError(`Certificate ${certificate.nice_name} does not exists`, { cause: err });
		}

		const certFiles = {};
		for (const fileName of fileNames) {
			try {
				certFiles[fileName] = await readFile(path.join(zipDirectory, fileName));
			} catch (err) {
				throw new error.ItemNotFoundError(`Certificate ${certificate.nice_name} is missing ${fileName}`, {
					cause: err,
				});
			}
		}

		const opName = path.join(dir, `npm-${data.id}-${Date.now()}.zip`);

		await writeFile(opName, zipSync(certFiles));
		logger.debug("zip completed : ", opName);
		return {
			fileName: opName,
		};
	},

	/**
	 * @param {Access}  access
	 * @param {Object}  data
	 * @param {Number}  data.id
	 * @param {String}  [data.reason]
	 * @returns {Promise}
	 */
	delete: async (access, data) => {
		access.can("certificates:manage");
		const row = await internalCertificate.get(access, { id: data.id });

		if (row.id === Number(process.env.DEFAULT_CERT_ID)) {
			throw new error.ValidationError("Certificate is still in use by the default host");
		}

		for (const hostModel of [proxyHostModel, redirectionHostModel, deadHostModel, streamModel]) {
			if (
				(await hostModel
					.query()
					.where("certificate_id", row.id)
					.orWhere("npmplus_mtls_certificate_id", row.id)
					.resultSize()) > 0
			) {
				throw new error.ValidationError("Certificate is still in use");
			}
		}

		if (acmeRequests.has(row.id)) {
			throw new error.ValidationError("Certificate is currently being requested or renewed");
		}

		await certificateModel.query().deleteById(row.id);

		// Add to audit log
		await internalAuditLog.add(access, {
			action: "deleted",
			object_type: "certificate",
			meta: row,
		});

		if (row.provider === "acme") {
			logger.info(`Revoking ACME certificates for Cert #${row.id}: ${row.domain_names.join(", ")}`);
			try {
				await internalCertificate.revokeAcme(row, `npm-${row.id}`, "0");
			} catch (err) {
				logger.error(err.message);
			}
			await internalCertificate.removeAcmeFiles(row.id);
		} else if (row.provider === "mtls") {
			await rm(internalCertificate.getCertFile(row), { force: true });
		} else {
			await rm(`/data/tls/custom/npm-${row.id}.crt`, { force: true });
			await rm(`/data/tls/custom/npm-${row.id}.issuer.crt`, { force: true });
			await rm(`/data/tls/custom/npm-${row.id}.key`, { force: true });
			await rm(`/data/tls/custom/npm-${row.id}.der`, { force: true });
		}
		return row;
	},

	/**
	 * All Certs
	 *
	 * @param   {Access}  access
	 * @param   {Array}   [expand]
	 * @returns {Promise}
	 */
	getAll: async (access, expand) => {
		access.can("certificates:view");

		const query = certificateModel
			.query()
			.groupBy("id")
			.allowGraph(
				"[owner,proxy_hosts,redirection_hosts,dead_hosts,streams,mtls_proxy_hosts,mtls_redirection_hosts,mtls_dead_hosts,mtls_streams]",
			)
			.orderBy("nice_name", "ASC");

		if (access.visibility !== "all") {
			query.andWhere("owner_user_id", access.token.getUserId(1));
		}

		if (expand) {
			query
				.withGraphFetched(`[${expand.join(", ")}]`)
				.modifyGraph("owner", (builder) => builder.select("id", "name", "avatar"))
				.modifyGraph(
					"[proxy_hosts, redirection_hosts, dead_hosts, mtls_proxy_hosts, mtls_redirection_hosts, mtls_dead_hosts]",
					(builder) => builder.select("id", "domain_names"),
				)
				.modifyGraph("[streams, mtls_streams]", (builder) =>
					builder.select("id", "incoming_port", "npmplus_name"),
				);
		}

		const rows = await query;
		for (const row of rows) row.is_default = row.id === Number(process.env.DEFAULT_CERT_ID);
		return rows;
	},

	/**
	 * Report use
	 *
	 * @param   {Access}  access
	 * @returns {Promise}
	 */
	getCount: (access) => {
		try {
			access.can("certificates:view");
		} catch {
			return 0;
		}

		const query = certificateModel.query();

		if (access.visibility !== "all") {
			query.andWhere("owner_user_id", access.token.getUserId(1));
		}

		return query.resultSize();
	},

	/**
	 * @param   {Object} certificate
	 * @returns {Promise}
	 */
	writeCustomCert: async (certificate) => {
		if (certificate.provider === "acme") {
			throw new Error("Refusing to write ACME certs here");
		}

		logger.info("Writing Custom Certificate:", certificate.id);

		if (certificate.provider === "mtls") {
			await writeFile(internalCertificate.getCertFile(certificate), certificate.certificate);
			return;
		}

		const certs = certificate.certificate.match(certificatePattern);
		await writeFile(`/data/tls/custom/npm-${certificate.id}.crt`, certificate.certificate);
		await writeFile(`/data/tls/custom/npm-${certificate.id}.issuer.crt`, certs.slice(1).join(""));
		await writeFile(`/data/tls/custom/npm-${certificate.id}.key`, certificate.certificate_key);
	},

	/**
	 * @param   {Access}   access
	 * @param   {Object}   data
	 * @param   {Array}    data.domain_names
	 * @returns {Promise}
	 */
	createQuickCertificate: (access, data) => {
		const certificate = { provider: "acme", domain_names: data.domain_names };
		for (const key of certificateFields) if (key in data) certificate[key] = data[key];
		return internalCertificate.create(access, certificate);
	},

	/**
	 * Validates that the certs provided are good.
	 * Nothing is changed or stored.
	 *
	 * @param   {Access}  access
	 * @param   {Object}  data
	 * @param   {Object}  data.files
	 * @returns {Object}
	 */
	validate: (access, data) => {
		access.can("certificates:manage");
		const finalData = {};
		for (const [name, [file]] of Object.entries(data.files)) {
			if (!internalCertificate.allowedSslFiles.includes(name)) continue;
			const content = file.buffer.toString();
			if (name === "certificate_key") {
				finalData[name] = internalCertificate.checkPrivateKey(content);
			} else if (
				content.split("-----BEGIN CERTIFICATE-----").length - 1 !==
				(content.match(certificatePattern)?.length ?? 0)
			) {
				throw new error.ValidationError("Certificate file contains an incomplete certificate");
			} else {
				finalData[name] = internalCertificate.getCertificateInfo(content, true);
			}
		}

		if (
			finalData.certificate &&
			finalData.certificate_key &&
			!new X509Certificate(data.files.certificate[0].buffer).checkPrivateKey(
				createPrivateKey(data.files.certificate_key[0].buffer),
			)
		) {
			throw new error.ValidationError("Certificate Key does not match the Certificate");
		}

		return finalData;
	},

	/**
	 * @param   {Access}  access
	 * @param   {Object}  data
	 * @param   {Number}  data.id
	 * @param   {Object}  data.files
	 * @returns {Promise}
	 */
	upload: async (access, data) => {
		const row = await internalCertificate.get(access, { id: data.id });
		if (row.provider !== "other" && row.provider !== "mtls") {
			throw new error.ValidationError("Cannot upload certificates for this type of provider");
		}
		const isMtls = row.provider === "mtls";

		const validations = internalCertificate.validate(access, data);
		if (validations.certificate === undefined) throw new error.ValidationError("Certificate file was not provided");
		if (!isMtls && validations.certificate_key === undefined) {
			throw new error.ValidationError("Certificate Key file was not provided");
		}

		const certs = {};
		for (const [name, [file]] of Object.entries(data.files)) {
			if ((isMtls ? ["certificate"] : internalCertificate.allowedSslFiles).includes(name)) {
				certs[name] = file.buffer.toString();
			}
		}

		const certificate = await certificateModel.query().patchAndFetchById(row.id, {
			expires_on: new Date(validations.certificate.dates.to * 1000).toISOString().slice(0, 19).replace("T", " "),
			domain_names: validations.certificate.cn,
		});

		await internalAuditLog.add(access, {
			action: "updated",
			object_type: "certificate",
			meta: certificate,
		});

		await internalCertificate.writeCustomCert({ ...certificate, ...certs });
		await internalNginx.reload();
		return certificate;
	},

	/**
	 * Uses the openssl command to validate the private key.
	 * It will save the file to disk first, then run commands on it, then delete the file.
	 *
	 * @param {String}  privateKey    This is the entire key contents as a string
	 */
	checkPrivateKey: (privateKey) => {
		try {
			createPrivateKey(privateKey);
			return true;
		} catch (err) {
			throw new error.ValidationError(`Certificate Key is not valid (${err.message})`, undefined, { cause: err });
		}
	},

	/**
	 * Uses the openssl command to both validate and get info out of the certificate.
	 * It will save the file to disk first, then run commands on it, then delete the file.
	 *
	 * @param {String}  certificate      This is the entire cert contents as a string
	 * @param {Boolean} [throwExpired]  Throw when the certificate is out of date
	 */
	getCertificateInfo: (certificate, throwExpired) => {
		const certData = {};

		try {
			const cert = new X509Certificate(certificate);

			if (cert.subjectAltName) {
				certData.cn = cert.subjectAltName
					.split(", ")
					.map((entry) => entry.slice(entry.indexOf(":") + 1).trim());
			} else {
				const cnMatch = cnPattern.exec(cert.subject);
				if (cnMatch?.groups.cn) {
					certData.cn = [cnMatch.groups.cn.trim()];
				} else {
					certData.cn = [];
				}
			}

			if (cert.issuer) {
				certData.issuer = cert.issuer.replaceAll("\n", ", ");
			}

			const validFrom = Math.floor(cert.validFromDate.getTime() / 1000);
			const validTo = Math.floor(cert.validToDate.getTime() / 1000);

			if (Number.isNaN(validFrom) || Number.isNaN(validTo)) {
				throw new error.ValidationError("Could not determine dates from certificate");
			}

			const now = Math.floor(Date.now() / 1000);
			if (throwExpired && validTo < now) {
				throw new error.ValidationError("Certificate has expired");
			}

			certData.dates = {
				from: validFrom,
				to: validTo,
			};

			return certData;
		} catch (err) {
			throw new error.ValidationError(`Certificate is not valid (${err.message})`, undefined, { cause: err });
		}
	},

	/**
	 * Requests a certificate, an existing one is only renewed if it is due
	 * @param   {Object}   certificate   the certificate row
	 * @param   {Boolean}  [force]       renew it even if it is not due and revoke the old one
	 * @returns {Promise}              the changed columns of the certificate row
	 */
	requestAcme: async (certificate, force) => {
		if (acmeRequests.has(certificate.id)) {
			throw new error.ValidationError(`Cert #${certificate.id} is already being requested or renewed`);
		}
		acmeRequests.add(certificate.id);

		try {
			const certFile = internalCertificate.getCertFile(certificate);
			const oldCert = existsSync(certFile) ? await readFile(certFile, "utf8") : "";

			const env = {};
			const args = ["run", "--cert.name", `npm-${certificate.id}`];
			for (const domain of certificate.domain_names) {
				args.push("--domains", domainToASCII(domain).replace(/^\[|\]$/gu, ""));
			}
			if (certificate.npmplus_dns_provider) {
				const dnsProvider = dnsProviders[certificate.npmplus_dns_provider];
				if (!dnsProvider) {
					throw new error.ValidationError(`Unknown DNS provider '${certificate.npmplus_dns_provider}'`);
				}

				const credentials = parseEnv(certificate.npmplus_dns_provider_credentials.replace(/[ \t]+$/gmu, ""));
				for (const variable of dnsProvider.variables) {
					if (credentials[variable]) env[variable] = credentials[variable];
				}
				if (Object.keys(env).length === 0) {
					throw new error.ValidationError(
						`The credentials contain no variable of the DNS provider ${dnsProvider.name}`,
					);
				}

				args.push("--dns", certificate.npmplus_dns_provider);
			} else {
				args.push("--http");
			}
			if (certificate.npmplus_propagation_seconds > 0) {
				args.push("--dns.propagation.wait", `${certificate.npmplus_propagation_seconds}s`);
			}
			if (force) args.push("--renew-force");
			if (certificate.npmplus_reuse_key) args.push("--reuse-key");
			if (force || certificate.npmplus_acme_server !== process.env.ACME_SERVER) args.push("--ari-disable");

			const result = await utils.execFile("lego", args, false, env);
			if (result) logger.info(result);

			if (force) {
				try {
					await writeFile(`/data/tls/acme/certificates/npm-${certificate.id}-old.crt`, oldCert);
					await internalCertificate.revokeAcme(certificate, `npm-${certificate.id}-old`, "4");
				} catch {
					// do nothing
				} finally {
					await rm(`/data/tls/acme/certificates/npm-${certificate.id}-old.crt`, { force: true });
				}
			}

			const cert = await readFile(certFile, "utf8");
			const certInfo = internalCertificate.getCertificateInfo(cert);
			return {
				nice_name: getNiceName(certificate.domain_names),
				expires_on: new Date(certInfo.dates.to * 1000).toISOString().slice(0, 19).replace("T", " "),
				npmplus_acme_server: cert === oldCert ? certificate.npmplus_acme_server : process.env.ACME_SERVER,
			};
		} finally {
			acmeRequests.delete(certificate.id);
		}
	},

	/**
	 * @param   {Access}  access
	 * @param   {Object}  data
	 * @param   {Number}  data.id
	 * @returns {Promise}
	 */
	renew: async (access, data) => {
		access.can("certificates:manage");
		const certificate = await internalCertificate.get(access, data);

		if (certificate.provider === "acme") {
			logger.info(
				`Renewing ACME certificates for Cert #${certificate.id}: ${certificate.domain_names.join(", ")}`,
			);
			const updatedCertificate = await certificateModel
				.query()
				.patchAndFetchById(
					certificate.id,
					await internalCertificate.requestAcme({ ...certificate, npmplus_reuse_key: false }, true),
				);

			try {
				await internalNginx.reload();
			} finally {
				// Add to audit log
				await internalAuditLog.add(access, {
					action: "renewed",
					object_type: "certificate",
					meta: updatedCertificate,
				});
			}

			return updatedCertificate;
		}

		throw new error.ValidationError("Only ACME certificates can be renewed");
	},

	/**
	 * @param   {Object}  certificate   the certificate row
	 * @param   {String}  name          the file name of the certificate
	 * @param   {String}  reason        the revocation reason code
	 * @returns {Promise}
	 */
	revokeAcme: async (certificate, name, reason) => {
		const server = certificate.npmplus_acme_server || process.env.ACME_SERVER;
		if (!existsSync(`/data/tls/acme/accounts/${new URL(server).host.replace(":", "_")}/npmplus/account.json`)) {
			throw new Error("The ACME account of the certificate is not available, so it can not be revoked");
		}

		await utils.execFile("lego", [
			"certificates",
			"revoke",
			"--cert.name",
			name,
			"--server",
			server,
			"--reason",
			reason,
			"--keep",
		]);
	},

	/**
	 * @param   {Number}  id    the certificate id
	 * @returns {Promise}
	 */
	removeAcmeFiles: async (id) => {
		await rm(`/data/tls/acme/certificates/npm-${id}.crt`, { force: true });
		await rm(`/data/tls/acme/certificates/npm-${id}.issuer.crt`, { force: true });
		await rm(`/data/tls/acme/certificates/npm-${id}.key`, { force: true });
		await rm(`/data/tls/acme/certificates/npm-${id}.json`, { force: true });
		await rm(`/data/tls/acme/certificates/npm-${id}.der`, { force: true });
	},

	/**
	 *
	 * @param   {Object}    payload
	 * @param   {string[]}  payload.domains
	 * @returns
	 */
	testHttpsChallenge: async (access, payload) => {
		access.can("certificates:manage");

		await writeFile("/data/tls/acme/acme-challenge/.well-known/acme-challenge/test-challenge", "Success", {
			encoding: "utf8",
		});

		return Promise.all(
			payload.domains.map(async (domain) => ({
				domain,
				status: await internalCertificate.performTestForDomain(domain),
			})),
		);
	},

	performTestForDomain: async (domain) => {
		logger.info(`Testing http challenge for ${domain}`);
		let result;
		try {
			const response = await fetch("https://www.site24x7.com/tools/restapi-tester", {
				method: "POST",
				headers: {
					"User-Agent": `NPMplus/${pjson.version}`,
					"Content-Type": "application/x-www-form-urlencoded",
				},
				body: `method=G&url=${encodeURI(`http://${domainToASCII(domain)}/.well-known/acme-challenge/test-challenge`)}&bodytype=T&locationid=10`,
			});

			try {
				result = await response.json();

				if (!response.ok) {
					logger.warn(
						`Failed to test HTTP challenge for domain ${domain} because HTTP status code ${response.status} was returned: ${result.message}`,
					);
				}
			} catch (err) {
				if (!response.ok) {
					logger.warn(
						`Failed to test HTTP challenge for domain ${domain} because HTTP status code ${response.status} was returned`,
					);
				} else {
					logger.warn(
						`Failed to test HTTP challenge for domain ${domain} because response failed to be parsed: ${err.message}`,
					);
				}
			}
		} catch (err) {
			logger.warn(`Failed to test HTTP challenge for domain ${domain}`, err);
		}

		if (!result) {
			// Some error occurred while trying to get the data
			return "failed";
		}
		if (result.error) {
			logger.info(
				`HTTP challenge test failed for domain ${domain} because error was returned: ${result.error.msg}`,
			);
			return `other:${result.error.msg}`;
		}
		if (`${result.responsecode}` === "200" && result.htmlresponse === "Success") {
			// Server exists and has responded with the correct data
			return "ok";
		}
		if (`${result.responsecode}` === "200") {
			// Server exists but has responded with wrong data
			logger.info(
				`HTTP challenge test failed for domain ${domain} because of invalid returned data:`,
				result.htmlresponse,
			);
			return "wrong-data";
		}
		if (`${result.responsecode}` === "404") {
			// Server exists but responded with a 404
			logger.info(`HTTP challenge test failed for domain ${domain} because code 404 was returned`);
			return "404";
		}
		if (
			`${result.responsecode}` === "0" ||
			(typeof result.reason === "string" && result.reason.toLowerCase() === "host unavailable")
		) {
			// Server does not exist at domain
			logger.info(`HTTP challenge test failed for domain ${domain} the host was not found`);
			return "no-host";
		}
		// Other errors
		logger.info(`HTTP challenge test failed for domain ${domain} because code ${result.responsecode} was returned`);
		return `other:${result.responsecode}`;
	},

	getCertFile: ({ id, provider }) => {
		if (provider === "acme") return `/data/tls/acme/certificates/npm-${id}.crt`;
		if (provider === "mtls") return `/data/tls/mtls/npm-${id}.pem`;
		return `/data/tls/custom/npm-${id}.crt`;
	},
};

export default internalCertificate;
