import { readdir, writeFile } from "node:fs/promises";
import dnsPlugins from "./certbot/dns-plugins.json" with { type: "json" };
import internalCertificate from "./internal/certificate.js";
import internalHost from "./internal/host.js";
import internalNginx from "./internal/nginx.js";
import internalProxyHost from "./internal/proxy-host.js";
import { internalProxyUpstream, internalStreamUpstream } from "./internal/upstream.js";
import internalUser from "./internal/user.js";
import Access from "./lib/access.js";
import { installPlugins } from "./lib/certbot.js";
import { readSecret } from "./lib/helpers.js";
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

	const initialAdminEmail = await readSecret("INITIAL_ADMIN_EMAIL");
	const initialAdminPassword = await readSecret("INITIAL_ADMIN_PASSWORD");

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

	await settingModel.query().deleteById("oidc-config");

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
	const plugins = [];

	for (const certificate of await certificateModel.query().where("provider", "letsencrypt")) {
		if (certificate.npmplus_dns_provider) {
			if (dnsPlugins[certificate.npmplus_dns_provider]?.package_name === undefined) {
				logger.warn(
					`Unknown DNS provider '${certificate.npmplus_dns_provider}' for Cert #${certificate.id}, skipping Certbot plugin installation`,
				);
			} else if (!plugins.includes(certificate.npmplus_dns_provider)) {
				plugins.push(certificate.npmplus_dns_provider);
			}

			await writeFile(
				`/tmp/certbot-credentials/credentials-${certificate.id}`,
				certificate.npmplus_dns_provider_credentials,
				{ mode: 0o600 },
			);
		}
	}

	try {
		await installPlugins(plugins);
	} catch (err) {
		logger.error(err.message);
		return;
	}

	if (plugins.length > 0) {
		logger.info(`Added Certbot plugins ${plugins.join(", ")}`);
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

	for (const file of await readdir("/data/tls/certbot/renewal")) {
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
			.where("enabled", 1)
			.withGraphFetched("[access_lists.[clients,items],certificate,locations.access_lists.[clients,items]]");
		for (const host of proxyHosts) {
			await internalNginx.configure(proxyModel, "proxy_host", host, { skipReload: true });
		}

		const redirectionHosts = await redirectionModel.query().where("enabled", 1).withGraphFetched("certificate");
		for (const host of redirectionHosts) {
			await internalNginx.configure(redirectionModel, "redirection_host", host, { skipReload: true });
		}

		const deadHosts = await deadModel.query().where("enabled", 1).withGraphFetched("certificate");
		for (const host of deadHosts) {
			await internalNginx.configure(deadModel, "dead_host", host, { skipReload: true });
		}

		const streamHosts = await streamModel.query().where("enabled", 1).withGraphFetched("certificate");
		for (const host of streamHosts) {
			await internalNginx.configure(streamModel, "stream", host, { skipReload: true });
		}

		await writeFile("/data/npmplus/env.sha512sum", process.env.ENV_SHA512SUM);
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

export const isSetup = async () => {
	const row = await userModel.query().select("id").first();
	return row?.id > 0;
};

export default async () => {
	await setupDefaultUser();
	await setupDefaultSettings();
	await setupCertbotPlugins();
	await removeOrphanedCertbotFiles();
	await regenerateAllHosts();
	await setupAio();
};
