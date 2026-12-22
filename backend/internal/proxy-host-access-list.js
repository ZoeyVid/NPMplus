import { readdir, rm, writeFile } from "node:fs/promises";
import _ from "lodash";
import errs from "../lib/error.js";
import { access as logger } from "../logger.js";
import accessListModel from "../models/access_list.js";
import internalAccessList from "./access-list.js";

const omissions = () => ["is_deleted", "owner.is_deleted", "certificate.is_deleted"];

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
		const first = lists[0] || null; // satisfy any and the geoblocking status need to be specified in the first acl

		// only allow everyone through when every attached list ends with "allow all",
		// a single restrictive list must not be widened by the others
		const allAllowed =
			lists.length > 0 &&
			lists.every((l) => {
				const last = (l.clients || []).at(-1);
				return last?.directive === "allow" && last?.address?.trim().toLowerCase() === "all";
			});
		const catchAll = allAllowed ? { directive: "allow", address: "all" } : { directive: "deny", address: "all" };

		const specificRules = lists
			.flatMap((l) => l.clients || [])
			.filter((c) => c.address?.trim().toLowerCase() !== "all");
		// No IP policy is distinct from an explicit catch-all-only policy.
		const hasClientRules = lists.some((entry) => (entry.clients || []).length > 0);
		const clients = hasClientRules ? [...specificRules, catchAll] : [];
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
	 * Masks the access lists in the locations and the proxy host
	 * @param {*} proxyHost
	 * @returns
	 */
	maskAccessListItems: (proxyHost) => {
		if (!proxyHost) {
			return proxyHost;
		}

		return {
			..._.omit(proxyHost, omissions()),
			access_lists: proxyHost.access_lists?.map((accessList) => internalAccessList.maskItems(accessList)),
			locations: proxyHost.locations?.map((location) => ({
				...location,
				access_lists: location.access_lists?.map((accessList) => internalAccessList.maskItems(accessList)),
			})),
		};
	},

	/**
	 * Populates the access_lists object in proxyHost and proxyHost.locations with the actual object
	 * data
	 * @param {*} proxyHost
	 * @returns
	 */
	populateLocationAccessLists: async (proxyHost, transaction) => {
		if (!proxyHost || !Array.isArray(proxyHost.locations) || proxyHost.locations.length === 0) {
			return proxyHost;
		}
		internalProxyHostAccessList.cleanAccessListTypes(proxyHost);

		const allIds = [
			...new Set(
				proxyHost.locations.flatMap((location) =>
					location.npmplus_access_list_type === "custom" && Array.isArray(location.npmplus_access_list_ids)
						? location.npmplus_access_list_ids
						: [],
				),
			),
		];

		if (allIds.length === 0) {
			proxyHost.locations = proxyHost.locations.map((location) => ({
				...location,
				access_lists: [],
			}));
			return proxyHost;
		}

		const rows = await accessListModel
			.query(transaction)
			.whereIn("id", allIds)
			.andWhere("is_deleted", 0)
			.withGraphFetched("[clients,items]");

		const byId = new Map(rows.map((row) => [row.id, row]));

		proxyHost.locations = proxyHost.locations.map((location) => {
			const ids = Array.isArray(location.npmplus_access_list_ids) ? location.npmplus_access_list_ids : [];

			return {
				...location,
				access_lists: ids.map((id) => byId.get(id)).filter(Boolean),
			};
		});
		return proxyHost;
	},

	/**
	 * Ensures the provided acls are valid (if custom, at least 1 acl must be specified)
	 * @param {Access} access the caller's access object, used to scope the
	 * allowed ACL ids to the caller's own lists for non-admins
	 * @param {*} proxyHost
	 * @returns
	 */
	validateAccessLists: async (access, proxyHost, existingHost = {}) => {
		if (!proxyHost) {
			return;
		}
		// Access is required so a future caller cannot silently skip the
		// ownership scoping below (that would reopen the IDOR).
		if (!access) {
			throw new errs.PermissionError();
		}
		if (proxyHost.npmplus_access_list_type === "global") {
			throw new errs.ValidationError("The global access list type is only allowed for locations");
		}

		const existingByKey = new Map();
		for (const item of [existingHost, ...(existingHost.locations ?? [])]) {
			const key = item === existingHost ? "host" : `${item.path}|${item.location_type}`;
			existingByKey.set(key, item);
		}
		const items = [[proxyHost, existingHost]];
		for (const location of proxyHost.locations ?? existingHost.locations ?? []) {
			const key = `${location.path}|${location.location_type}`;
			items.push([location, existingByKey.get(key) ?? {}]);
		}

		const aclIds = new Set(); // make sure no ACLs are being submitted that have been deleted
		for (const [item, existing] of items) {
			const accessListType = item.npmplus_access_list_type ?? existing.npmplus_access_list_type;
			if (accessListType !== "custom") continue;
			const accessListIds =
				item.npmplus_access_list_ids ??
				existing.npmplus_access_list_ids ??
				(existing.access_lists ?? []).map((entry) => entry.id);
			if (!Array.isArray(accessListIds) || accessListIds.length === 0) {
				throw new errs.ValidationError("Custom Access Lists require at least 1 access list to be specified");
			}
			// This should never happen unless a different frontend is used. Proper deduplication happens later
			if (new Set(accessListIds).size !== accessListIds.length) {
				throw new errs.ValidationError("Duplicate Access Lists Found");
			}
			for (const id of accessListIds) aclIds.add(id);
		}

		// make sure no ACLs that are being uploaded have been deleted
		if (aclIds.size > 0) {
			// canAdmin throws for non-admins; the try/catch turns it into a
			// plain check (same pattern as lib/nginx-privilege.js).
			let isAdminAccess = true;
			try {
				access.canAdmin();
			} catch {
				isAdminAccess = false;
			}
			const query = accessListModel
				.query()
				.whereIn("id", [...aclIds])
				.andWhere("is_deleted", 0);
			// A non-admin may only attach access lists they own: otherwise the
			// ACL id becomes a handle onto another user's allow/deny rules and
			// basic-auth usernames via the expand endpoints (IDOR). Keeping an
			// already attached list (possibly attached by an admin) is allowed.
			const keptIds = new Set();
			for (const item of [existingHost, ...(existingHost.locations ?? [])]) {
				for (const entry of item.access_lists ?? []) keptIds.add(entry.id);
			}
			if (!isAdminAccess) {
				query.where((builder) => {
					builder.where("owner_user_id", access.token.getUserId(1)).orWhereIn("id", [...keptIds]);
				});
			}
			const rows = await query.select("id");

			const validIds = new Set(rows.map((row) => row.id));
			const invalidIds = [...aclIds].filter((id) => !validIds.has(id));
			if (invalidIds.length > 0) {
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
		const getAccessListIds = (item) => {
			if (item.npmplus_access_list_type === "custom") {
				return item.npmplus_access_list_ids ?? item.access_lists?.map(({ id }) => id) ?? [];
			}
			return [];
		};

		proxyHost.npmplus_access_list_ids = getAccessListIds(proxyHost);
		for (const location of proxyHost.locations ?? []) location.npmplus_access_list_ids = getAccessListIds(location);
		return proxyHost;
	},
};

export default internalProxyHostAccessList;
