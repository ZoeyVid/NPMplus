import { parseEnv } from "node:util";
import dnsProviders from "../acme/dns-providers.json" with { type: "json" };
import { migrate as logger } from "../logger.js";

const migrateName = "certbot_to_lego";

const providerNames = {
	aliyun: "alidns",
	arvan: "arvancloud",
	azure: "azuredns",
	baidu: "baiducloud",
	domainoffensive: "dode",
	gandi: "gandiv5",
	google: "gcloud",
	"hetzner-cloud": "hetzner",
	kas: "allinkl",
	namecom: "namedotcom",
	nsone: "ns1",
	online: "onlinenet",
	powerdns: "pdns",
	rcode0: "rcodezero",
	rfc2136: "dnsupdate",
	timeweb: "timewebcloud",
	websupportsk: "websupport",
};

const multiProviderNames = {
	domainnameshop: "domeneshop",
	fastdns: "edgedns",
	linodev4: "linode",
	rfc2136: "dnsupdate",
	webnames: "webnamesru",
};

const variables = {
	active24: { dns_active24_api_key: "ACTIVE24_API_KEY", dns_active24_secret: "ACTIVE24_SECRET" },
	aliyun: { dns_aliyun_access_key: "ALICLOUD_ACCESS_KEY", dns_aliyun_access_key_secret: "ALICLOUD_SECRET_KEY" },
	arvan: { dns_arvan_key: "ARVANCLOUD_API_KEY" },
	azure: {
		dns_azure_sp_client_id: "AZURE_CLIENT_ID",
		dns_azure_sp_client_secret: "AZURE_CLIENT_SECRET",
		dns_azure_tenant_id: "AZURE_TENANT_ID",
	},
	baidu: { dns_baidu_access_key: "BAIDUCLOUD_ACCESS_KEY_ID", dns_baidu_secret_key: "BAIDUCLOUD_SECRET_ACCESS_KEY" },
	beget: {
		beget_plugin_username: "BEGET_USERNAME",
		beget_plugin_password: "BEGET_PASSWORD",
		dns_beget_login: "BEGET_USERNAME",
		dns_beget_username: "BEGET_USERNAME",
		dns_beget_password: "BEGET_PASSWORD",
		dns_beget_plugin_username: "BEGET_USERNAME",
		dns_beget_plugin_password: "BEGET_PASSWORD",
	},
	bunny: { dns_bunny_api_key: "BUNNY_API_KEY" },
	cloudflare: {
		dns_cloudflare_api_token: "CF_DNS_API_TOKEN",
		dns_cloudflare_email: "CF_API_EMAIL",
		dns_cloudflare_api_key: "CF_API_KEY",
	},
	cloudns: {
		dns_cloudns_auth_id: "CLOUDNS_AUTH_ID",
		dns_cloudns_sub_auth_id: "CLOUDNS_SUB_AUTH_ID",
		dns_cloudns_auth_password: "CLOUDNS_AUTH_PASSWORD",
	},
	constellix: { dns_constellix_apikey: "CONSTELLIX_API_KEY", dns_constellix_secretkey: "CONSTELLIX_SECRET_KEY" },
	corenetworks: {
		dns_corenetworks_username: "CORENETWORKS_LOGIN",
		dns_corenetworks_password: "CORENETWORKS_PASSWORD",
	},
	cpanel: {
		cpanel_url: "CPANEL_BASE_URL",
		cpanel_username: "CPANEL_USERNAME",
		cpanel_token: "CPANEL_TOKEN",
		cpanel_api_token: "CPANEL_TOKEN",
	},
	ddnss: { dns_ddnss_token: "DDNSS_KEY" },
	desec: { dns_desec_token: "DESEC_TOKEN" },
	digitalocean: { dns_digitalocean_token: "DO_AUTH_TOKEN" },
	directadmin: {
		directadmin_url: "DIRECTADMIN_API_URL",
		directadmin_username: "DIRECTADMIN_USERNAME",
		directadmin_password: "DIRECTADMIN_PASSWORD",
		dns_directadmin_url: "DIRECTADMIN_API_URL",
		dns_directadmin_username: "DIRECTADMIN_USERNAME",
		dns_directadmin_password: "DIRECTADMIN_PASSWORD",
	},
	dnsimple: { dns_dnsimple_token: "DNSIMPLE_OAUTH_TOKEN" },
	dnsmadeeasy: {
		dns_dnsmadeeasy_api_key: "DNSMADEEASY_API_KEY",
		dns_dnsmadeeasy_secret_key: "DNSMADEEASY_API_SECRET",
	},
	domainoffensive: { dns_do_api_token: "DODE_TOKEN", dns_domainoffensive_api_token: "DODE_TOKEN" },
	domeneshop: {
		dns_domeneshop_client_token: "DOMENESHOP_API_TOKEN",
		dns_domeneshop_client_secret: "DOMENESHOP_API_SECRET",
	},
	dreamhost: { dns_dreamhost_api_key: "DREAMHOST_API_KEY" },
	duckdns: { dns_duckdns_token: "DUCKDNS_TOKEN" },
	dynu: { dns_dynu_auth_token: "DYNU_API_KEY" },
	easydns: {
		dns_easydns_usertoken: "EASYDNS_TOKEN",
		dns_easydns_userkey: "EASYDNS_KEY",
		dns_easydns_endpoint: "EASYDNS_ENDPOINT",
	},
	edgedns: {
		client_token: "AKAMAI_CLIENT_TOKEN",
		client_secret: "AKAMAI_CLIENT_SECRET",
		access_token: "AKAMAI_ACCESS_TOKEN",
		host: "AKAMAI_HOST",
		account_key: "AKAMAI_ACCOUNT_SWITCH_KEY",
		edgedns_client_token: "AKAMAI_CLIENT_TOKEN",
		edgedns_client_secret: "AKAMAI_CLIENT_SECRET",
		edgedns_access_token: "AKAMAI_ACCESS_TOKEN",
		edgedns_host: "AKAMAI_HOST",
	},
	edgeone: { dns_edgeone_secret_id: "EDGEONE_SECRET_ID", dns_edgeone_secret_key: "EDGEONE_SECRET_KEY" },
	eurodns: { dns_eurodns_applicationId: "EURODNS_APP_ID", dns_eurodns_apiKey: "EURODNS_API_KEY" },
	gandi: { dns_gandi_token: "GANDIV5_PERSONAL_ACCESS_TOKEN", dns_gandi_api_key: "GANDIV5_API_KEY" },
	gcore: { dns_gcore_apitoken: "GCORE_PERMANENT_API_TOKEN", dns_gcore_api_key: "GCORE_PERMANENT_API_TOKEN" },
	glesys: { dns_glesys_user: "GLESYS_API_USER", dns_glesys_password: "GLESYS_API_KEY" },
	godaddy: { dns_godaddy_key: "GODADDY_API_KEY", dns_godaddy_secret: "GODADDY_API_SECRET" },
	hetzner: { dns_hetzner_api_token: "HETZNER_API_TOKEN" },
	"hetzner-cloud": { dns_hetzner_cloud_api_token: "HETZNER_API_TOKEN" },
	hostinger: { dns_hostinger_api_token: "HOSTINGER_API_TOKEN" },
	hostingnl: { dns_hostingnl_api_key: "HOSTINGNL_API_KEY" },
	infomaniak: { dns_infomaniak_token: "INFOMANIAK_ACCESS_TOKEN" },
	inwx: {
		dns_inwx_username: "INWX_USERNAME",
		dns_inwx_password: "INWX_PASSWORD",
		dns_inwx_shared_secret: "INWX_SHARED_SECRET",
	},
	ispconfig: {
		dns_ispconfig_endpoint: "ISPCONFIG_SERVER_URL",
		dns_ispconfig_username: "ISPCONFIG_USERNAME",
		dns_ispconfig_password: "ISPCONFIG_PASSWORD",
	},
	joker: { dns_joker_username: "JOKER_USERNAME", dns_joker_password: "JOKER_PASSWORD" },
	kas: { dns_kas_user: "ALL_INKL_LOGIN", dns_kas_password: "ALL_INKL_PASSWORD" },
	leaseweb: { dns_leaseweb_api_token: "LEASEWEB_API_KEY" },
	linode: { dns_linode_key: "LINODE_TOKEN" },
	loopia: { dns_loopia_user: "LOOPIA_API_USER", dns_loopia_password: "LOOPIA_API_PASSWORD" },
	luadns: { dns_luadns_email: "LUADNS_API_USERNAME", dns_luadns_token: "LUADNS_API_TOKEN" },
	mijnhost: { dns_mijn_host_api_key: "MIJNHOST_API_KEY" },
	namecheap: { dns_namecheap_username: "NAMECHEAP_API_USER", dns_namecheap_api_key: "NAMECHEAP_API_KEY" },
	namecom: { dns_namecom_username: "NAMECOM_USERNAME", dns_namecom_token: "NAMECOM_API_TOKEN" },
	netcup: {
		dns_netcup_api_v1_key: "NETCUPV1_API_KEY",
		dns_netcup_customer_id: "NETCUP_CUSTOMER_NUMBER",
		dns_netcup_api_key: "NETCUP_API_KEY",
		dns_netcup_api_password: "NETCUP_API_PASSWORD",
	},
	nicru: {
		dns_nicru_username: "NICRU_USER",
		dns_nicru_password: "NICRU_PASSWORD",
		dns_nicru_client_id: "NICRU_SERVICE_ID",
		dns_nicru_client_secret: "NICRU_SECRET",
	},
	njalla: { dns_njalla_token: "NJALLA_TOKEN" },
	noderings: { dns_noderings_token: "NODERINGS_TOKEN" },
	nsone: { dns_nsone_api_key: "NS1_API_KEY" },
	online: { dns_online_token: "ONLINENET_API_TOKEN" },
	ovh: {
		dns_ovh_endpoint: "OVH_ENDPOINT",
		dns_ovh_application_key: "OVH_APPLICATION_KEY",
		dns_ovh_application_secret: "OVH_APPLICATION_SECRET",
		dns_ovh_consumer_key: "OVH_CONSUMER_KEY",
	},
	plesk: {
		dns_plesk_api_url: "PLESK_SERVER_BASE_URL",
		dns_plesk_username: "PLESK_USERNAME",
		dns_plesk_password: "PLESK_PASSWORD",
	},
	porkbun: { dns_porkbun_key: "PORKBUN_API_KEY", dns_porkbun_secret: "PORKBUN_SECRET_API_KEY" },
	powerdns: {
		dns_pdns_endpoint: "PDNS_API_URL",
		dns_pdns_api_key: "PDNS_API_KEY",
		dns_pdns_server_id: "PDNS_SERVER_NAME",
		dns_powerdns_api_url: "PDNS_API_URL",
		dns_powerdns_api_key: "PDNS_API_KEY",
	},
	rcode0: { dns_rcode0_api_key: "RCODEZERO_API_TOKEN" },
	regru: { dns_username: "REGRU_USERNAME", dns_password: "REGRU_PASSWORD" },
	rfc2136: { dns_rfc2136_name: "DNSUPDATE_TSIG_KEY", dns_rfc2136_secret: "DNSUPDATE_TSIG_SECRET" },
	route53: {
		aws_access_key_id: "AWS_ACCESS_KEY_ID",
		aws_secret_access_key: "AWS_SECRET_ACCESS_KEY",
		region: "AWS_REGION",
	},
	scaleway: { dns_scaleway_application_token: "SCW_SECRET_KEY" },
	simply: { dns_simply_api_key: "SIMPLY_API_KEY" },
	spaceship: { api_key: "SPACESHIP_API_KEY", api_secret: "SPACESHIP_API_SECRET" },
	tencentcloud: {
		dns_tencentcloud_secret_id: "TENCENTCLOUD_SECRET_ID",
		dns_tencentcloud_secret_key: "TENCENTCLOUD_SECRET_KEY",
	},
	timeweb: { dns_timeweb_api_key: "TIMEWEBCLOUD_AUTH_TOKEN" },
	vultr: { dns_vultr_key: "VULTR_API_KEY" },
	websupport: {
		dns_websupport_identifier: "WEBSUPPORT_API_KEY",
		dns_websupport_secret_key: "WEBSUPPORT_SECRET",
	},
	websupportsk: {
		dns_websupport_identifier: "WEBSUPPORT_API_KEY",
		dns_websupport_secret_key: "WEBSUPPORT_SECRET",
		dns_websupportsk_api_key: "WEBSUPPORT_API_KEY",
		dns_websupportsk_secret: "WEBSUPPORT_SECRET",
	},
	wedos: { dns_wedos_user: "WEDOS_USERNAME", dns_wedos_auth: "WEDOS_WAPI_PASSWORD" },
	zoneedit: { dns_zoneedit_user: "ZONEEDIT_USER", dns_zoneedit_token: "ZONEEDIT_AUTH_TOKEN" },
};

/**
 * Migrate
 *
 * @see https://knexjs.org/guide/migrations.html#migration-api
 *
 * @param   {Object} knex
 * @returns {Promise}
 */
const up = async (knex) => {
	logger.info(`[${migrateName}] Migrating Up...`);

	await knex.schema.alterTable("certificate", (table) => {
		table.string("npmplus_acme_server", 255).notNull().defaultTo("");
	});

	for (const certificate of await knex("certificate")
		.select("id", "npmplus_dns_provider", "npmplus_dns_provider_credentials")
		.where("provider", "acme")) {
		if (!certificate.npmplus_dns_provider) continue;

		const oldProvider = certificate.npmplus_dns_provider;
		const text = certificate.npmplus_dns_provider_credentials.trim();
		const credentials = parseEnv(text.replace(/[ \t]+$/gmu, ""));

		const env = {};
		for (const [key, variable] of Object.entries(variables[oldProvider] ?? {})) {
			if (credentials[key]) env[variable] = credentials[key];
		}

		let provider = providerNames[oldProvider] ?? oldProvider;
		if (oldProvider === "dnsmulti") {
			provider = multiProviderNames[credentials.dns_multi_provider] ?? credentials.dns_multi_provider;
			for (const [key, value] of Object.entries(credentials)) {
				if (key !== "dns_multi_provider") env[key.replace("RFC2136_", "DNSUPDATE_")] = value;
			}
		}
		if (oldProvider === "google" && text.startsWith("{")) env.GCE_SERVICE_ACCOUNT = text;
		if (oldProvider === "ionos" && credentials.dns_ionos_prefix) {
			env.IONOS_API_KEY = `${credentials.dns_ionos_prefix}.${credentials.dns_ionos_secret}`;
		}
		if (oldProvider === "joker" && env.JOKER_USERNAME) env.JOKER_API_MODE = "SVC";
		if (oldProvider === "rfc2136" && credentials.dns_rfc2136_server) {
			const server = credentials.dns_rfc2136_server;
			const port = credentials.dns_rfc2136_port ?? 53;
			env.DNSUPDATE_NAMESERVER = server.includes(":") ? `[${server}]:${port}` : `${server}:${port}`;
			env.DNSUPDATE_TSIG_ALGORITHM = `${credentials.dns_rfc2136_algorithm?.toLowerCase() ?? "hmac-md5"}.`;
		}
		if (env.ISPCONFIG_SERVER_URL && !env.ISPCONFIG_SERVER_URL.endsWith(".php")) {
			env.ISPCONFIG_SERVER_URL = new URL("/remote/json.php", env.ISPCONFIG_SERVER_URL).href;
		}
		if (env.NETCUPV1_API_KEY) provider = "netcupv1";

		for (const [key, value] of Object.entries(credentials)) {
			const variable = key.toUpperCase();
			if (dnsProviders[provider]?.variables.includes(variable)) env[variable] = value;
		}

		if (!dnsProviders[provider] || Object.keys(env).length === 0) {
			logger.warn(
				`[${migrateName}] The DNS provider '${oldProvider}' of Cert #${certificate.id} can not be migrated, the certificate needs to be recreated`,
			);
			continue;
		}

		let newCredentials = "";
		for (const [variable, value] of Object.entries(env)) {
			let quote = "'";
			if (value.includes("'")) quote = '"';
			if (value.includes("'") && value.includes('"')) quote = "`";
			newCredentials += `${variable}=${quote}${value}${quote}\n`;
		}
		await knex("certificate")
			.where("id", certificate.id)
			.update({ npmplus_dns_provider: provider, npmplus_dns_provider_credentials: newCredentials });
	}
	logger.info(`[${migrateName}] certificate Table altered`);
};

/**
 * Undo Migrate
 *
 * @param   {Object} _knex
 * @returns {Promise}
 */
const down = (_knex) => {
	throw new Error(`[${migrateName}] You can't migrate down this one.`);
};

export { down, up };
