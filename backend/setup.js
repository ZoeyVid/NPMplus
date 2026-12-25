import crypto from "node:crypto";
import { readdir, readFile, unlink, writeFile } from "node:fs/promises";
import internalCertificate from "./internal/certificate.js";
import internalHost from "./internal/host.js";
import internalNginx from "./internal/nginx.js";
import internalProxyHost from "./internal/proxy-host.js";
import internalProxyHostAccessList from "./internal/proxy-host-access-list.js";
import { internalProxyUpstream, internalStreamUpstream } from "./internal/upstream.js";
import internalUser from "./internal/user.js";
import Access from "./lib/access.js";
import { installPlugins } from "./lib/certbot.js";
import errs from "./lib/error.js";
import { readSecret } from "./lib/helpers.js";
import utils from "./lib/utils.js";
import { setup as logger } from "./logger.js";
import certificateModel from "./models/certificate.js";
import deadModel from "./models/dead_host.js";
import proxyModel from "./models/proxy_host.js";
import proxyUpstreamModel from "./models/proxy_upstream.js";
import redirectionModel from "./models/redirection_host.js";
import settingModel from "./models/setting.js";
import streamModel from "./models/stream.js";
import streamUpstreamModel from "./models/stream_upstream.js";
import userModel from "./models/user.js";

const setupTokenPath = process.env.INITIAL_SETUP_TOKEN_FILE || "/data/npmplus/setup-token";
const setupTokenIsManaged = !process.env.INITIAL_SETUP_TOKEN && !process.env.INITIAL_SETUP_TOKEN_FILE;

const readConfiguredSetupToken = async () => {
	if (process.env.INITIAL_SETUP_TOKEN) return process.env.INITIAL_SETUP_TOKEN.trim();
	try {
		return (await readFile(setupTokenPath, "utf8")).trim();
	} catch (err) {
		if (err.code !== "ENOENT") throw err;
		return "";
	}
};

const ensureSetupToken = async () => {
	if (await isSetup()) {
		await removeSetupToken();
		return;
	}

	const configuredToken = await readConfiguredSetupToken();
	if (configuredToken) {
		if (configuredToken.length < 32) {
			throw new errs.ConfigurationError(
				"The configured initial setup token must contain at least 32 characters.",
			);
		}
		return;
	}

	const token = crypto.randomBytes(32).toString("hex");
	try {
		await writeFile(setupTokenPath, `${token}\n`, { mode: 0o600, flag: "wx" });
	} catch (err) {
		if (err.code !== "EEXIST") throw err;
	}
	logger.warn(`Initial setup is locked. Read the one-time token with: docker exec npmplus cat ${setupTokenPath}`);
};

const verifySetupToken = async (candidate) => {
	const expected = await readConfiguredSetupToken();
	if (!expected || typeof candidate !== "string") return false;
	const supplied = candidate.trim();
	const expectedBuffer = Buffer.from(expected);
	const suppliedBuffer = Buffer.from(supplied);
	return expectedBuffer.length === suppliedBuffer.length && crypto.timingSafeEqual(expectedBuffer, suppliedBuffer);
};

const removeSetupToken = async () => {
	if (!setupTokenIsManaged) return;
	try {
		await unlink(setupTokenPath);
	} catch (err) {
		if (err.code !== "ENOENT") throw err;
	}
};
const regRenewalConf = /^npm-(?<id>\d+)\.conf$/u;

/**
 * Creates a default admin users if one doesn't already exist in the database
 *
 * @returns {Promise}
 */
const setupDefaultUser = async () => {
	if (await isSetup()) {
		if (
			process.env.INITIAL_ADMIN_EMAIL ||
			process.env.INITIAL_ADMIN_EMAIL_FILE ||
			process.env.INITIAL_ADMIN_PASSWORD ||
			process.env.INITIAL_ADMIN_PASSWORD_FILE
		) {
			logger.warn(
				"INITIAL_ADMIN_EMAIL(_FILE) and INITIAL_ADMIN_PASSWORD(_FILE) are only used on the first start, since a user already exists you can remove them.",
			);
		}
		return;
	}

	const initialAdminEmail = (await readSecret("INITIAL_ADMIN_EMAIL"))?.toLowerCase().trim();
	const initialAdminPassword = await readSecret("INITIAL_ADMIN_PASSWORD");

	// This will only create a new user when there are no active users in the database
	// and the email plus either the password value or password file are set.
	// Otherwise, users should be shown the setup wizard in the frontend.
	// I'm keeping this legacy behavior in case some people are automating deployments.

	if (!initialAdminEmail || !initialAdminPassword) {
		return;
	}

	// Create a new user and set password
	logger.info(`Creating initial user: ${initialAdminEmail}`);

	const access = new Access(null);
	await access.load(true);

	await internalUser.create(access, {
		email: initialAdminEmail,
		name: "Administrator",
		npmplus_is_admin: true,
		auth: {
			type: "password",
			secret: initialAdminPassword,
		},
	});
	logger.info(`Initial admin user creation completed: ${initialAdminEmail}`);
	await removeSetupToken();
};

/**
 * Creates default settings if they don't already exist in the database
 *
 * @returns {Promise}
 */
const setupDefaultSettings = async () => {
	if (!(await settingModel.query().select("id").where({ id: "default-site" }).first())?.id) {
		await settingModel.query().insert({
			id: "default-site",
			value: process.env.INITIAL_DEFAULT_PAGE || "congratulations",
		});
		logger.info("Default settings added");
	} else if (process.env.INITIAL_DEFAULT_PAGE) {
		logger.warn(
			"INITIAL_DEFAULT_PAGE is only used on the first start, since the default site already exists you can remove it.",
		);
	}

	if ((await settingModel.query().select("id").where({ id: "oidc-config" }).first())?.id) {
		await settingModel.query().deleteById("oidc-config");
	}

	const defaultSite = await settingModel.query().where({ id: "default-site" }).first();
	try {
		await internalNginx.generateConfig("default", defaultSite);
	} catch (err) {
		logger.error(`Default site could not be generated, falling back to the congratulations page: ${err.message}`);
		await internalNginx.generateConfig("default", { ...defaultSite, value: "congratulations" });
	}
};

/**
 * Installs all Certbot plugins which are required for an installed certificate
 *
 * @returns {Promise}
 */
const setupCertbotPlugins = async () => {
	const certificates = await certificateModel.query().where("is_deleted", 0).andWhere("provider", "letsencrypt");

	if (certificates?.length > 0) {
		const plugins = [];

		for (const certificate of certificates) {
			if (certificate.npmplus_dns_challenge) {
				if (plugins.indexOf(certificate.npmplus_dns_provider) === -1) {
					plugins.push(certificate.npmplus_dns_provider);
				}

				await writeFile(
					`/tmp/certbot-credentials/credentials-${certificate.id}`,
					certificate.npmplus_dns_provider_credentials,
					{ mode: 0o600 },
				);
			}
		}

		if (plugins.length > 0) {
			try {
				await installPlugins(plugins);
				logger.info(`Certbot plugins are available: ${plugins.join(", ")}`);
			} catch (err) {
				// A missing optional DNS plugin must not keep the API offline. The
				// affected renewal will fail explicitly until the operator uses an
				// image that contains the reviewed plugin.
				logger.warn(`Certbot plugin preload skipped: ${err.message}`);
			}
		}
	}
};

/**
 * Removes the Certbot files of certificates which no longer exist, so they are not renewed anymore
 *
 * @returns {Promise}
 */
const removeOrphanedCertbotFiles = async () => {
	const ids = new Set(
		(await certificateModel.query().where("provider", "letsencrypt").select("id")).map(({ id }) => id),
	);

	let renewalFiles;
	try {
		renewalFiles = await readdir("/data/tls/certbot/renewal");
	} catch (err) {
		if (err?.code === "ENOENT") return;
		throw err;
	}

	for (const file of renewalFiles) {
		const id = Number(file.match(regRenewalConf)?.groups.id);
		if (!id || ids.has(id)) continue;
		await internalCertificate.removeCertbotFiles(id);
		logger.warn(`Removed the Certbot files of Cert #${id}, since there is no Certbot certificate with this id`);
	}
};

/**
 * regenerate all hosts if needed
 *
 * @returns {Promise}
 */
const regenerateAllHosts = async () => {
	if (process.env.REGENERATE_ALL === "true") {
		const proxyUpstreams = await proxyUpstreamModel.query().withGraphFetched("servers");
		for (const upstream of proxyUpstreams) {
			await internalProxyUpstream.configure(upstream, { skipReload: true });
		}

		const streamUpstreams = await streamUpstreamModel.query().withGraphFetched("servers");
		for (const upstream of streamUpstreams) {
			await internalStreamUpstream.configure(upstream, { skipReload: true });
		}

		const proxyHosts = await proxyModel
			.query()
			.where("is_deleted", 0)
			.andWhere("enabled", 1)
			.withGraphFetched("[access_lists.[clients,items],certificate,locations.access_lists.[clients,items]]");

		if (proxyHosts?.length > 0) {
			// locations dont contain access list objects, so prepopulate them before generating the nginx files
			const updatedProxyHosts = await Promise.all(
				proxyHosts.map((host) => {
					const cleanedHost = internalProxyHostAccessList.cleanAccessListTypes(host);
					return internalProxyHostAccessList.populateLocationAccessLists(cleanedHost);
				}),
			);

			for (const host of updatedProxyHosts) {
				await internalNginx.configure(proxyModel, "proxy_host", host, { skipReload: true });
			}
		}

		const redirectionHosts = await redirectionModel
			.query()
			.where("is_deleted", 0)
			.andWhere("enabled", 1)
			.withGraphFetched("certificate");

		if (redirectionHosts?.length > 0) {
			for (const host of redirectionHosts) {
				await internalNginx.configure(redirectionModel, "redirection_host", host, { skipReload: true });
			}
		}

		const deadHosts = await deadModel
			.query()
			.where("is_deleted", 0)
			.andWhere("enabled", 1)
			.withGraphFetched("certificate");

		if (deadHosts?.length > 0) {
			for (const host of deadHosts) {
				await internalNginx.configure(deadModel, "dead_host", host, { skipReload: true });
			}
		}

		const streamHosts = await streamModel
			.query()
			.where("is_deleted", 0)
			.andWhere("enabled", 1)
			.withGraphFetched("certificate");

		if (streamHosts?.length > 0) {
			for (const host of streamHosts) {
				await internalNginx.configure(streamModel, "stream", host, { skipReload: true });
			}
		}

		await utils.writeHash();
		await internalNginx.reload();
	}
};

/**
 * Creates the AIO proxy host if enabled and not already present
 *
 * @returns {Promise}
 */
const setupAio = async () => {
	const domain = process.env.NC_DOMAIN;
	if (process.env.NC_AIO !== "true" || !domain) return;
	if ((await internalHost.isHostnameTaken(domain)).is_taken) return;

	const access = new Access(null);
	await access.load(true);

	try {
		await internalProxyHost.create(access, {
			domain_names: [domain],
			forward_scheme: "http",
			forward_host: "127.0.0.1",
			forward_port: 11000,
			npmplus_disable_crowdsec_appsec: true,
			npmplus_disable_proxy_request_buffering: true,
			npmplus_proxy_response_buffering: "ram_only_forced",
			npmplus_upstream_compression: true,
			certificate_id: "new",
			ssl_forced: true,
			hsts_enabled: true,
			hsts_subdomains: true,
			npmplus_http3_support: true,
		});
		logger.info("AIO proxy host created");
	} catch (err) {
		logger.error(`AIO proxy host setup failed, create it manually in the NPMplus UI: ${err.message}`);
	}
};

const isSetup = async () => {
	const row = await userModel.query().select("id").where("is_deleted", 0).first();
	return row?.id > 0;
};

const setup = async () => {
	await setupDefaultUser();
	await ensureSetupToken();
	await setupDefaultSettings();
	await setupCertbotPlugins();
	await removeOrphanedCertbotFiles();
	await regenerateAllHosts();
	await setupAio();
};

export { ensureSetupToken, isSetup, removeSetupToken, verifySetupToken };
export default setup;
