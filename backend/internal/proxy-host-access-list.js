import { readdir, rm, writeFile } from "node:fs/promises";
import errs from "../lib/error.js";
import { access as logger } from "../logger.js";
import accessListModel from "../models/access_list.js";

const getMergedItems = (accessLists) => {
	const seen = new Set();
	const merged = [];

	for (const accessList of accessLists || []) {
		for (const item of accessList.items || []) {
			if (item.username && item.password && !seen.has(item.username)) {
				seen.add(item.username);
				merged.push(item);
			}
		}
	}
	return merged;
};

const writeHtpasswdFile = async (filename, accessLists) => {
	const items = getMergedItems(accessLists);
	if (items.length === 0) return;
	await writeFile(filename, items.map(({ username, password }) => `${username}:${password}\n`).join(""), {
		encoding: "utf8",
	});
	logger.debug("Wrote access file:", filename);
};

const getGeoCountries = (lists, mode) =>
	new Set(lists.filter((l) => l.npmplus_geo_mode === mode).flatMap((l) => l.npmplus_geo_countries));

const internalProxyHostAccessList = {
	/**
	 *
	 * @param {*} list
	 * @returns
	 */
	buildAclFile: (list) => {
		const lists = list || [];
		const first = lists[0] || null; // satisfy any, allow unknown countries and the geoblocking status need to be specified in the first acl

		const last = (first?.clients || []).at(-1);
		const catchAll =
			last?.directive === "allow" && last?.address?.trim().toLowerCase() === "all"
				? { directive: "allow", address: "all" }
				: { directive: "deny", address: "all" };

		const specificRules = lists
			.flatMap((l) => l.clients || [])
			.filter((c) => c.address?.trim().toLowerCase() !== "all");
		const clients = specificRules.length === 0 ? [] : [...specificRules, catchAll];
		const hasWhitelist = lists.some((l) => l.npmplus_geo_mode === "allow");
		return {
			items: getMergedItems(lists),
			clients,
			satisfy_any: Boolean(first?.satisfy_any),
			pass_auth: lists.every((l) => l.pass_auth || !l.items?.length),
			source_acl_ids: lists.map((l) => l.id).filter((id) => Number.isInteger(id)),
			npmplus_geo_mode: hasWhitelist ? "allow" : "deny",
			npmplus_geo_countries: [
				...(hasWhitelist
					? getGeoCountries(lists, "allow").difference(getGeoCountries(lists, "deny"))
					: getGeoCountries(lists, "deny")),
			],
			npmplus_geo_allow_unknown: first?.npmplus_geo_allow_unknown !== false,
			npmplus_geo_status: first?.npmplus_geo_status,
		};
	},

	/**
	 *
	 * @param {*} proxyHost
	 */
	delete: async (proxyHost) => {
		const prefix = `host-${proxyHost.id}`;
		for (const entry of await readdir("/data/access", { withFileTypes: true })) {
			if (entry.isFile() && (entry.name === prefix || entry.name.startsWith(`${prefix}-`))) {
				await rm(`/data/access/${entry.name}`, { force: true });
			}
		}
	},

	/**
	 * Generates the output htpasswd file on the filesystem
	 * @param {*} proxyHost
	 */
	build: async (host_type, proxyHost) => {
		if (host_type !== "proxy_host") {
			return;
		}

		// cleanup all old files for this host and regenerate
		await internalProxyHostAccessList.delete(proxyHost);

		await writeHtpasswdFile(`/data/access/host-${proxyHost.id}`, proxyHost.access_lists);

		for (const location of proxyHost.locations || []) {
			// global will use the host file name anyway
			if (location.npmplus_access_list_type === "custom") {
				await writeHtpasswdFile(
					`/data/access/host-${proxyHost.id}-location-${location.id}`,
					location.access_lists,
				);
			}
		}
	},

	/**
	 * Ensures the provided acls are valid (if custom, at least 1 acl must be specified)
	 * @param {Access} access
	 * @param {*} proxyHost
	 * @returns
	 */
	validateAccessLists: async (access, proxyHost, existingHost = {}) => {
		if (!proxyHost) {
			return;
		}
		if (proxyHost.npmplus_access_list_type === "global") {
			throw new errs.ValidationError("The global access list type is only allowed for locations");
		}
		const aclIds = new Set(); // make sure no ACLs are being submitted that have been deleted
		for (const item of [proxyHost, ...(proxyHost.locations ?? [])]) {
			if (item.npmplus_access_list_type !== "custom") continue;
			if (!Array.isArray(item.npmplus_access_list_ids) || item.npmplus_access_list_ids.length === 0) {
				throw new errs.ValidationError("Custom Access Lists require at least 1 access list to be specified");
			}
			// This should never happen unless a different frontend is used. Proper deduplication happens later
			if (new Set(item.npmplus_access_list_ids).size !== item.npmplus_access_list_ids.length) {
				throw new errs.ValidationError("Duplicate Access Lists Found");
			}
			for (const id of item.npmplus_access_list_ids) aclIds.add(id);
		}
		// make sure no ACLs that are being uploaded have been deleted
		if (aclIds.size > 0) {
			const query = accessListModel
				.query()
				.whereIn("id", [...aclIds])
				.select("id");

			if (access.visibility !== "all") {
				const keptIds = [];
				for (const item of [existingHost, ...(existingHost.locations ?? [])]) {
					for (const accessList of item.access_lists ?? []) keptIds.push(accessList.id);
				}
				query.andWhere((builder) => {
					builder.where("owner_user_id", access.token.getUserId(1)).orWhereIn("id", keptIds);
				});
			}

			if ((await query).length !== aclIds.size) {
				throw new errs.ValidationError("One or more selected Access Lists no longer exist");
			}
		}
	},

	/**
	 * used by the create/update functions of proxy_host, this sets the npmplus_access_list_ids
	 * @param {Object} proxyHost
	 * @returns {Object}
	 */
	cleanAccessListTypes(proxyHost) {
		for (const item of [proxyHost, ...(proxyHost.locations ?? [])]) {
			if (item.npmplus_access_list_type === "custom") {
				item.npmplus_access_list_ids ??= item.access_lists?.map(({ id }) => id) ?? [];
			} else {
				item.npmplus_access_list_ids = [];
			}
		}
		return proxyHost;
	},
};

export default internalProxyHostAccessList;
