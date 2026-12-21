import bcrypt from "bcryptjs";
import errs from "../lib/error.js";
import accessListModel from "../models/access_list.js";
import accessListAuthModel from "../models/access_list_auth.js";
import accessListClientModel from "../models/access_list_client.js";
import locationModel from "../models/location.js";
import proxyHostModel from "../models/proxy_host.js";
import internalAuditLog from "./audit-log.js";
import internalNginx from "./nginx.js";

const hasMisplacedAllRule = (clients = []) =>
	clients
		.filter(({ address }) => address)
		.some(({ address }, index, rules) => (address.toLowerCase() === "all") !== (index === rules.length - 1));

const internalAccessList = {
	/**
	 * @param   {Access}  access
	 * @param   {Object}  data
	 * @returns {Promise}
	 */
	create: async (access, data) => {
		access.can("access_lists:manage");
		if (data.items?.some((item) => !item.password)) {
			throw new errs.ValidationError("New access list users need a password");
		}
		if (data.items?.some((item) => item.password && bcrypt.truncates(item.password))) {
			throw new errs.ValidationError("Access list passwords can not be longer than 72 bytes");
		}
		if (new Set(data.items?.map(({ username }) => username)).size !== (data.items?.length ?? 0)) {
			throw new errs.ValidationError("Access list usernames need to be unique");
		}
		if (
			(data.items ?? []).length === 0 &&
			(data.clients ?? []).every(({ address = "" }) => ["", "all"].includes(address.trim().toLowerCase())) &&
			data.npmplus_geo_mode !== "allow" &&
			!data.npmplus_geo_countries?.length &&
			data.npmplus_geo_allow_unknown !== false
		) {
			throw new errs.ValidationError(
				"Access list needs at least one user, one rule that is not all or geoblocking",
			);
		}
		if (hasMisplacedAllRule(data.clients)) {
			throw new errs.ValidationError("Access list rules need to end with exactly one all rule");
		}
		if (
			(data.npmplus_geo_mode === "allow" ||
				data.npmplus_geo_countries?.length > 0 ||
				data.npmplus_geo_allow_unknown === false) &&
			process.env.GEOIP_COUNTRY !== "true"
		) {
			throw new errs.ValidationError(
				"Geoblocking requires /data/geoip/GeoLite2-Country.mmdb, place it there and restart NPMplus",
			);
		}

		const items = [];
		for (const item of data.items ?? []) {
			items.push({ username: item.username, password: await bcrypt.hash(item.password, 5) });
		}

		const row = await accessListModel.transaction(async (trx) => {
			const insertedRow = await accessListModel.query(trx).insertAndFetch({
				name: data.name,
				satisfy_any: data.satisfy_any,
				pass_auth: data.pass_auth,
				npmplus_geo_mode: data.npmplus_geo_mode,
				npmplus_geo_countries: data.npmplus_geo_countries,
				npmplus_geo_allow_unknown: data.npmplus_geo_allow_unknown,
				npmplus_geo_status: data.npmplus_geo_status,
				owner_user_id: access.token.getUserId(1),
			});

			// Items
			for (const item of items) {
				await accessListAuthModel.query(trx).insert({ access_list_id: insertedRow.id, ...item });
			}

			// Clients
			for (const { address, directive } of (data.clients ?? []).filter((client) => client.address)) {
				await accessListClientModel.query(trx).insert({ access_list_id: insertedRow.id, address, directive });
			}

			return insertedRow;
		});

		data.id = row.id;

		// re-fetch with expansions
		const freshRow = await internalAccessList.get(access, {
			id: data.id,
			expand: ["items", "clients"],
		});

		// Add to audit log
		await internalAuditLog.add(access, {
			action: "created",
			object_type: "access-list",
			meta: freshRow,
		});

		return freshRow;
	},

	/**
	 * @param  {Access}  access
	 * @param  {Object}  data
	 * @param  {Integer} data.id
	 * @param  {String}  [data.name]
	 * @param  {String}  [data.items]
	 * @return {Promise}
	 */
	update: async (access, data) => {
		access.can("access_lists:manage");
		const row = await internalAccessList.get(access, { id: data.id, expand: ["items", "clients"] });
		if (
			data.items?.some((item) => !item.password && !row.items.some(({ username }) => username === item.username))
		) {
			throw new errs.ValidationError("New access list users need a password");
		}
		if (data.items?.some((item) => item.password && bcrypt.truncates(item.password))) {
			throw new errs.ValidationError("Access list passwords can not be longer than 72 bytes");
		}
		if (new Set(data.items?.map(({ username }) => username)).size !== (data.items?.length ?? 0)) {
			throw new errs.ValidationError("Access list usernames need to be unique");
		}
		if (
			(data.items ?? row.items).length === 0 &&
			(data.clients ?? row.clients ?? []).every(({ address = "" }) =>
				["", "all"].includes(address.trim().toLowerCase()),
			) &&
			(data.npmplus_geo_mode ?? row.npmplus_geo_mode) === "deny" &&
			(data.npmplus_geo_countries ?? row.npmplus_geo_countries).length === 0 &&
			(data.npmplus_geo_allow_unknown ?? row.npmplus_geo_allow_unknown)
		) {
			throw new errs.ValidationError(
				"Access list needs at least one user, one rule that is not all or geoblocking",
			);
		}
		if (hasMisplacedAllRule(data.clients)) {
			throw new errs.ValidationError("Access list rules need to end with exactly one all rule");
		}
		if (
			((data.npmplus_geo_mode ?? row.npmplus_geo_mode) === "allow" ||
				(data.npmplus_geo_countries ?? row.npmplus_geo_countries).length > 0 ||
				!(data.npmplus_geo_allow_unknown ?? row.npmplus_geo_allow_unknown)) &&
			process.env.GEOIP_COUNTRY !== "true"
		) {
			throw new errs.ValidationError(
				"Geoblocking requires /data/geoip/GeoLite2-Country.mmdb, place it there and restart NPMplus",
			);
		}

		const items = [];
		for (const item of data.items ?? []) {
			items.push({
				username: item.username,
				password: item.password
					? await bcrypt.hash(item.password, 5)
					: row.items.find(({ username }) => username === item.username).password,
			});
		}

		await accessListModel.transaction(async (trx) => {
			// patch fields if specified
			await accessListModel.query(trx).where({ id: data.id }).patch({
				name: data.name,
				satisfy_any: data.satisfy_any,
				pass_auth: data.pass_auth,
				npmplus_geo_mode: data.npmplus_geo_mode,
				npmplus_geo_countries: data.npmplus_geo_countries,
				npmplus_geo_allow_unknown: data.npmplus_geo_allow_unknown,
				npmplus_geo_status: data.npmplus_geo_status,
			});

			// Check for items and add/update/remove them
			if (data.items) {
				await accessListAuthModel.query(trx).delete().where("access_list_id", data.id);
				for (const item of items) {
					await accessListAuthModel.query(trx).insert({ access_list_id: data.id, ...item });
				}
			}

			// Check for clients and add/update/remove them
			if (data.clients) {
				await accessListClientModel.query(trx).delete().where("access_list_id", data.id);

				for (const { address, directive } of data.clients.filter((client) => client.address)) {
					await accessListClientModel.query(trx).insert({ access_list_id: data.id, address, directive });
				}
			}
		});

		// re-fetch with expansions
		const freshRow = await internalAccessList.get(access, {
			id: data.id,
			expand: [
				"items",
				"clients",
				"proxy_hosts.[certificate,access_lists.[clients,items],locations.access_lists.[clients,items]]",
			],
		});

		const savedRow = { ...freshRow, proxy_hosts: undefined };

		try {
			for (const host of freshRow.proxy_hosts) {
				await internalNginx.configure(proxyHostModel, "proxy_host", host, { skipReload: true });
			}
			await internalNginx.reload();
		} finally {
			// Add to audit log
			await internalAuditLog.add(access, {
				action: "updated",
				object_type: "access-list",
				meta: savedRow,
			});
		}

		return savedRow;
	},

	/**
	 * @param  {Access}   access
	 * @param  {Object}   data
	 * @param  {Integer}  data.id
	 * @param  {Array}    [data.expand]
	 * @return {Promise}
	 */
	get: async (access, data) => {
		access.can("access_lists:view");

		const query = accessListModel
			.query()
			.select("access_list.*", accessListModel.raw("COUNT(DISTINCT proxy_host.id) as proxy_host_count"))
			.leftJoin(
				"npmplus_proxy_host_access_list",
				"npmplus_proxy_host_access_list.access_list_id",
				"access_list.id",
			)
			.leftJoin("proxy_host", "proxy_host.id", "npmplus_proxy_host_access_list.proxy_host_id")
			.where("access_list.id", data.id)
			.groupBy("access_list.id")
			.allowGraph(
				"[items,clients,proxy_hosts.[certificate,access_lists.[clients,items],locations.access_lists.[clients,items]]]",
			)
			.first();

		if (access.visibility !== "all") {
			query.andWhere("access_list.owner_user_id", access.token.getUserId(1));
		}

		if (data.expand) query.withGraphFetched(`[${data.expand.join(", ")}]`);

		const row = await query;
		if (!row?.id) {
			throw new errs.ItemNotFoundError(data.id);
		}
		if (Array.isArray(row.proxy_hosts)) {
			row.proxy_hosts = [...new Map(row.proxy_hosts.map((host) => [host.id, host])).values()];
		}

		return row;
	},

	/**
	 * @param   {Access}  access
	 * @param   {Object}  data
	 * @param   {Integer} data.id
	 * @param   {String}  [data.reason]
	 * @returns {Promise}
	 */
	delete: async (access, data) => {
		access.can("access_lists:manage");
		const row = await internalAccessList.get(access, {
			id: data.id,
			expand: [
				"proxy_hosts.[certificate, access_lists.[clients,items], locations.access_lists.[clients,items]]",
				"items",
				"clients",
			],
		});
		// 1. update row to be deleted
		// 2. update any proxy hosts that were using it (ignoring permissions)
		// 3. reconfigure those hosts
		// 4. audit log

		for (const host of row.proxy_hosts) {
			// update the access_lists object
			host.access_lists = host.access_lists.filter((acl) => acl.id !== row.id);
			if (host.access_lists.length === 0) host.npmplus_access_list_type = "public";
			for (const location of host.locations) {
				location.access_lists = location.access_lists.filter((acl) => acl.id !== row.id);
				if (location.access_lists.length === 0 && location.npmplus_access_list_type === "custom") {
					location.npmplus_access_list_type = "global";
				}
			}
		}
		const deletedRow = { ...row, proxy_hosts: undefined };

		await accessListModel.transaction(async (trx) => {
			// 1. update row to be deleted
			await trx("npmplus_proxy_host_access_list").where("access_list_id", row.id).delete();
			await accessListAuthModel.query(trx).where("access_list_id", row.id).delete();
			await accessListClientModel.query(trx).where("access_list_id", row.id).delete();
			await accessListModel.query(trx).deleteById(row.id);
			// 2. update any proxy hosts that were using it (ignoring permissions)
			for (const host of row.proxy_hosts) {
				await proxyHostModel.query(trx).findById(host.id).patch({
					npmplus_access_list_type: host.npmplus_access_list_type,
				});
				for (const location of host.locations) {
					await locationModel.query(trx).where("id", location.id).patch({
						npmplus_access_list_type: location.npmplus_access_list_type,
					});
				}
			}
		});

		try {
			// 3. Write the changes to the config
			// Regenerate configs and htpasswd files
			for (const host of row.proxy_hosts) {
				await internalNginx.configure(proxyHostModel, "proxy_host", host, { skipReload: true });
			}

			await internalNginx.reload();
		} finally {
			// 4. audit log
			await internalAuditLog.add(access, {
				action: "deleted",
				object_type: "access-list",
				meta: deletedRow,
			});
		}
		return deletedRow;
	},

	/**
	 * All Lists
	 *
	 * @param   {Access}  access
	 * @param   {Array}   [expand]
	 * @returns {Promise}
	 */
	getAll: (access, expand) => {
		access.can("access_lists:view");

		const query = accessListModel
			.query()
			.select("access_list.*", accessListModel.raw("COUNT(DISTINCT proxy_host.id) as proxy_host_count"))
			.leftJoin(
				"npmplus_proxy_host_access_list",
				"npmplus_proxy_host_access_list.access_list_id",
				"access_list.id",
			)
			.leftJoin("proxy_host", "proxy_host.id", "npmplus_proxy_host_access_list.proxy_host_id")
			.groupBy("access_list.id")
			.allowGraph("[owner,items,clients]")
			.orderBy("access_list.name", "ASC");

		if (access.visibility !== "all") {
			query.andWhere("access_list.owner_user_id", access.token.getUserId(1));
		}

		if (expand) {
			query
				.withGraphFetched(`[${expand.join(", ")}]`)
				.modifyGraph("owner", (builder) => builder.select("id", "name", "avatar"));
		}

		return query;
	},

	/**
	 * Count is used in reports
	 *
	 * @param   {Access}  access
	 * @returns {Promise}
	 */
	getCount: (access) => {
		try {
			access.can("access_lists:view");
		} catch {
			return 0;
		}

		const query = accessListModel.query();

		if (access.visibility !== "all") {
			query.andWhere("owner_user_id", access.token.getUserId(1));
		}

		return query.resultSize();
	},
};

export default internalAccessList;
