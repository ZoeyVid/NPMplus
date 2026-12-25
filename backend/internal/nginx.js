import { rename, rm, writeFile } from "node:fs/promises";
import { Client, fetch } from "undici";
import errs from "../lib/error.js";
import { toAsciiDomain } from "../lib/helpers.js";
import updateOcspStaples from "../lib/ocsp.js";
import utils from "../lib/utils.js";
import { nginx as logger } from "../logger.js";
import internalProxyHostAccessList from "./proxy-host-access-list.js";

const controlApi = new Client("http://localhost", { connect: { socketPath: "/run/nginx-control.sock" } });
const authRequestProviders = ["anubis", "tinyauth", "oauth2proxy", "voidauth", "authelia", "authentik"];
const rawPlaceholderPattern = /^[ \t]*npmplus#raw#(?<index>\d+);$/gmu;

const internalNginx = {
	/**
	 * This will:
	 * - test the nginx config first to make sure it's OK
	 * - create / recreate the config for the host
	 * - test again
	 * - IF OK:  save the online status
	 * - IF BAD: save the offline status and rename the config
	 * - then reload nginx
	 *
	 * @param   {Object|String}  model
	 * @param   {String}         host_type
	 * @param   {Object}         host
	 * @returns {Promise}
	 */
	configure: async (model, host_type, host, { skipReload = false, trx } = {}) => {
		let status = {};

		// skip disabled hosts
		if (!host.enabled) return status;

		await internalProxyHostAccessList.build(host_type, host);

		// Render first: a failed render must leave the previous valid config on
		// disk untouched, so a rejected edit cannot take the host offline.
		let configWritten = false;

		try {
			configWritten = await internalNginx.generateConfig(host_type, host);
			await (skipReload ? utils.execFile("nginx", ["-tq"]) : internalNginx.reload());
			status = { npmplus_nginx_online: true, npmplus_nginx_err: "" };

			await rm(`${internalNginx.getConfigName(host_type, host.id)}.err`, { force: true });

			await model.query(trx).where("id", host.id).patch(status);
		} catch (err) {
			if (trx) throw err;
			logger.error(err.message);

			// config is bad, update status and rename config
			status = { npmplus_nginx_online: false, npmplus_nginx_err: err.message };

			await model.query().where("id", host.id).patch(status);

			// only a written config can be bad; a rejected render left the old one in place
			if (configWritten) await internalNginx.renameConfigAsError(host_type, host);
			if (!skipReload) await internalNginx.reload();
		}

		return status;
	},

	/**
	 * @returns {Promise}
	 */
	test: () => utils.execFile("nginx", ["-tq"]),

	/**
	 * @returns {Promise}
	 */
	reload: async () => {
		const promises = [];
		if (process.env.ACME_OCSP_STAPLING === "true") promises.push(updateOcspStaples("/data/tls/certbot/live"));
		if (process.env.CUSTOM_OCSP_STAPLING === "true") promises.push(updateOcspStaples("/data/tls/custom"));
		await Promise.all(promises);

		const res = await fetch("http://localhost/1/control/config", { method: "PATCH", dispatcher: controlApi });
		const logs = (await res.json()).logs.join("").trim();
		if (!res.ok) {
			throw new errs.CommandError(logs || `nginx reload failed with status ${res.status}, see container logs`);
		}
		return logs;
	},

	/**
	 * @param   {String}  host_type
	 * @param   {Integer} host_id
	 * @returns {String}
	 */
	getConfigName: (host_type, host_id) => {
		if (host_type === "default") {
			return "/data/nginx/default.conf";
		}
		return `/data/nginx/${host_type}/${host_id}.conf`;
	},

	/**
	 * Generates custom locations
	 * @param   {Object}  host
	 * @returns {Promise}
	 */
	renderLocations: async (host) => {
		let renderedLocations = "";

		for (const [idx, location] of (host.locations || []).entries()) {
			if (location.enabled === false) {
				continue;
			}

			if (
				location.forward_host?.includes("/") &&
				!location.forward_host.startsWith("/") &&
				!location.forward_host.startsWith("unix")
			) {
				const split = location.forward_host.split("/");

				location.forward_host = split.shift();
				location.forward_path = `/${split.join("/")}`;
			}

			if (location.forward_host?.startsWith("cu_") || location.forward_host?.startsWith("up_")) {
				location.forward_upstream_name = location.forward_host;
			} else {
				location.forward_upstream_name = `upstream_${host.id}_location_${idx}`;
			}
			if (["~", "~*"].includes(location.location_type)) {
				location.path = JSON.stringify(
					utils.assertNginxValue(`${location.location_type}${location.path}`, true),
				);
			} else if (["@", "=", "~", "~*", "^~", "$"].some((prefix) => location.path.startsWith(prefix))) {
				throw new errs.ValidationError(`${JSON.stringify(location.path)} can not be used as a location path`);
			} else {
				location.path = `${utils.assertNginxValue(location.location_type)}${utils.assertNginxValue(location.path)}`;
			}
			renderedLocations += await utils.renderEngine.renderFile("_proxy_host_custom_location.conf", {
				...location,
				env: host.env,
			});
		}

		return renderedLocations;
	},

	/**
	 * Generates upstream blocks for main host and custom locations
	 * @param   {Object}  host
	 * @returns {Promise}
	 */
	renderUpstreams: async (host) => {
		let renderedUpstreams = "";

		if (["http", "https", "grpc", "grpcs"].includes(host.forward_scheme)) {
			if (
				host.forward_host?.includes("/") &&
				!host.forward_host.startsWith("/") &&
				!host.forward_host.startsWith("unix")
			) {
				const split = host.forward_host.split("/");
				host.forward_host = split.shift();
				host.forward_path = `/${split.join("/")}`;
			}

			if (host.forward_host?.startsWith("cu_") || host.forward_host?.startsWith("up_")) {
				host.forward_upstream_name = host.forward_host;
			} else {
				host.forward_upstream_name = `upstream_${host.id}`;
				host.zone_size = await utils.getZoneSize([{ host: host.forward_host }]);
				renderedUpstreams += await utils.renderEngine.renderFile("_upstream.conf", host);
			}
		}

		for (const [idx, location] of (host.locations || []).entries()) {
			if (location.enabled === false) {
				continue;
			}

			if (!["http", "https", "grpc", "grpcs"].includes(location.forward_scheme)) {
				continue;
			}

			if (
				location.forward_host?.includes("/") &&
				!location.forward_host.startsWith("/") &&
				!location.forward_host.startsWith("unix")
			) {
				const split = location.forward_host.split("/");
				location.forward_host = split.shift();
				location.forward_path = `/${split.join("/")}`;
			}

			if (location.forward_host?.startsWith("cu_") || location.forward_host?.startsWith("up_")) {
				location.forward_upstream_name = location.forward_host;
			} else {
				location.forward_upstream_name = `upstream_${host.id}_location_${idx}`;
				location.zone_size = await utils.getZoneSize([{ host: location.forward_host }]);
				renderedUpstreams += await utils.renderEngine.renderFile("_upstream.conf", location);
			}
		}

		return renderedUpstreams;
	},

	/**
	 * @param   {String}  host_type
	 * @param   {Object}  host
	 * @returns {Promise}
	 */
	generateConfig: async (host_type, host_row) => {
		if (host_type === "stream") {
			const reservedPorts = [];
			if (host_row.tcp_forwarding) {
				reservedPorts.push(process.env.HTTPS_PORT, process.env.NPM_PORT);
				if (process.env.DISABLE_HTTP === "false") reservedPorts.push(process.env.HTTP_PORT);
			}
			if (host_row.udp_forwarding && process.env.DISABLE_H3_QUIC === "false") {
				reservedPorts.push(process.env.HTTPS_PORT);
			}
			const [first, last = first] = host_row.incoming_port.split("-").map(Number);
			for (const port of reservedPorts) {
				if (port >= first && port <= last) {
					throw new errs.ValidationError(`Port ${port} is already used by NPMplus itself`);
				}
			}
		} else if (process.env.DISABLE_HTTP === "true" && host_row.certificate_id === null) {
			throw new errs.ValidationError(
				"This host needs a TLS certificate, since HTTP is disabled (DISABLE_HTTP env)",
			);
		}

		// Prevent modifying the original object:
		const host = structuredClone(host_row);
		const raws = [];
		for (const item of [host, ...(host.locations ?? [])]) {
			for (const field of ["advanced_config", "npmplus_location_config", "npmplus_advanced_config"]) {
				if (item[field]) item[field] = `npmplus#raw#${raws.push(item[field]) - 1};`;
			}
		}

		const filename = internalNginx.getConfigName(host_type, host.id);

		host.env = process.env;

		if (
			host.forward_host?.includes("/") &&
			!host.forward_host.startsWith("/") &&
			!host.forward_host.startsWith("unix")
		) {
			const split = host.forward_host.split("/");
			host.forward_host = split.shift();
			host.forward_path = `/${split.join("/")}`;
		}

		if (host.domain_names) {
			host.server_names = host.domain_names.map((domain) =>
				JSON.stringify(utils.assertNginxValue(toAsciiDomain(domain), true)),
			);
		}
		if (host.npmplus_access_list_type === "custom") {
			// note that there is access_lists -> an array in the correct order
			// and access_list -> an object used in the config generation
			// note the (s) in the former and lack thereof in the latter
			host.access_list = internalProxyHostAccessList.buildAclFile(host.access_lists);
			host.access_list.geo_map_name = `host_${host.id}`;
			host.filename = `/data/access/host-${host.id}`;
		}
		host.geoblocking_access_lists = [];
		if (
			host.access_list &&
			(host.access_list.npmplus_geo_mode === "allow" || host.access_list.npmplus_geo_countries.length > 0)
		) {
			host.geoblocking_access_lists.push(host.access_list);
		}

		if (host_type === "proxy_host") host.upstreams = await internalNginx.renderUpstreams(host);
		if (host.forwarding_host) host.zone_size = await utils.getZoneSize([{ host: host.forwarding_host }]);

		const originalLocations = host.locations ? [...host.locations] : [];

		if (host.locations) {
			for (const location of host.locations) {
				if (location.npmplus_auth_request === "global") {
					location.npmplus_auth_request = host.npmplus_auth_request;
				}

				// an alias location path must end in / or ../ escapes the alias (nginx alias traversal)
				if (
					location.forward_scheme === "path" &&
					typeof location.forward_host === "string" &&
					location.forward_host.endsWith("/") &&
					typeof location.path === "string" &&
					!location.path.endsWith("/")
				) {
					location.path = `${location.path}/`;
				}
				if (location.npmplus_access_list_type === "global") {
					location.access_list = host.access_list;
					location.filename = host.filename;
				} else if (location.npmplus_access_list_type === "custom") {
					// note that there is access_lists -> an array in the correct order
					// and access_list -> an object used in the config generation
					// note the (s) in the former and lack thereof in the latter
					location.access_list = internalProxyHostAccessList.buildAclFile(location.access_lists);
					location.access_list.geo_map_name = `host_${host.id}_location_${location.id}`;
					location.filename = `/data/access/host-${host.id}-location-${location.id}`;
					if (
						location.access_list.npmplus_geo_mode === "allow" ||
						location.access_list.npmplus_geo_countries.length > 0
					) {
						host.geoblocking_access_lists.push(location.access_list);
					}
				}
				if (location.enabled === false) continue;
				if (location.path === "/.well-known/acme-challenge/" && location.location_type === "^~") {
					host.custom_acme_challenge_location = true;
				} else {
					location.ssl_forced = host.ssl_forced;
				}
				const provider =
					location.npmplus_auth_request === "authentik-send-basic-auth"
						? "authentik"
						: location.npmplus_auth_request;
				if (authRequestProviders.includes(provider)) host[`create_${provider}_locations`] = true;
			}

			host.locations = await internalNginx.renderLocations(host);
		}

		for (const provider of authRequestProviders) {
			let effectiveUpstream = "";

			if (
				(host.npmplus_auth_request === provider ||
					(provider === "authentik" && host.npmplus_auth_request === "authentik-send-basic-auth")) &&
				utils.isValidAuthRequestUpstream(host.npmplus_auth_request_upstream)
			) {
				effectiveUpstream = host.npmplus_auth_request_upstream;
			} else {
				for (const location of originalLocations) {
					if (
						location.enabled !== false &&
						(location.npmplus_auth_request === provider ||
							(provider === "authentik" &&
								location.npmplus_auth_request === "authentik-send-basic-auth")) &&
						utils.isValidAuthRequestUpstream(location.npmplus_auth_request_upstream)
					) {
						effectiveUpstream = location.npmplus_auth_request_upstream;
						break;
					}
				}
			}

			host[`auth_request_${provider}_upstream_resolved`] = effectiveUpstream;

			const upstream = effectiveUpstream || process.env[`AUTH_REQUEST_${provider.toUpperCase()}_UPSTREAM`];
			if (upstream) {
				host[`auth_request_${provider}_zone_size`] = await utils.getZoneSize([
					{ host: new URL(upstream).hostname },
				]);
			}
		}

		if (host_type === "proxy_host") {
			// A selected provider whose upstream cannot resolve would render
			// `zone <upstream> k;` with an empty size and break `nginx -t` for the
			// whole instance (issue #163) - fail this host instead with a clear reason.
			for (const provider of authRequestProviders) {
				const selected =
					host.npmplus_auth_request === provider ||
					(provider === "authentik" && host.npmplus_auth_request === "authentik-send-basic-auth") ||
					host[`create_${provider}_locations`] === true;
				if (selected && host[`auth_request_${provider}_zone_size`] === undefined) {
					throw new errs.ValidationError(
						`auth-request provider ${provider} is selected for proxy host ${host.id} but no upstream resolves; ` +
							`set npmplus_auth_request_upstream or the AUTH_REQUEST_${provider.toUpperCase()}_UPSTREAM environment variable`,
					);
				}
			}
		}

		const config_text = await utils.renderEngine.renderFile(`${host_type}.conf`, host);

		// write to a temp file and rename so nginx never observes a partial config
		await writeFile(
			`${filename}.tmp`,
			utils.reindent(config_text).replace(rawPlaceholderPattern, (_, index) => raws[index].trimEnd()),
			{ encoding: "utf8" },
		);
		await rename(`${filename}.tmp`, filename);
		logger.debug("Wrote config:", filename);

		return true;
	},

	/**
	 * @param   {String}  host_type
	 * @param   {Object}  [host]
	 * @returns {Promise}
	 */
	deleteConfig: async (host_type, host) => {
		const config_file = internalNginx.getConfigName(host_type, host?.id ?? 0);

		await rm(config_file, { force: true });
		await rm(`${config_file}.err`, { force: true });
	},

	/**
	 * @param   {String}  host_type
	 * @param   {Object}  [host]
	 * @returns {Promise}
	 */
	renameConfigAsError: async (host_type, host) => {
		const config_file = internalNginx.getConfigName(host_type, host?.id ?? 0);

		try {
			await rename(config_file, `${config_file}.err`);
		} catch (err) {
			if (err.code !== "ENOENT") throw err;
		}
	},
};

export default internalNginx;
