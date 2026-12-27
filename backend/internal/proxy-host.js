import errs from "../lib/error.js";
import { castJsonIfNeed, hasDuplicateDomains } from "../lib/helpers.js";
import locationModel from "../models/location.js";
import proxyHostModel from "../models/proxy_host.js";
import internalAuditLog from "./audit-log.js";
import internalCertificate from "./certificate.js";
import internalHost from "./host.js";
import internalNginx from "./nginx.js";
import internalProxyHostAccessList from "./proxy-host-access-list.js";
import { internalProxyUpstream } from "./upstream.js";

const upstreamPattern = /^up_\d+(?:\/|$)/u;

const hasAuthRequestUpstreamConflict = (host) => {
	const locations = (host.locations ?? []).filter(
		({ enabled, npmplus_auth_request = "none" }) => enabled !== false && npmplus_auth_request !== "none",
	);
	return locations.some((location) => {
		if (
			host.npmplus_auth_request?.replace("-send-basic-auth", "") ===
			location.npmplus_auth_request?.replace("-send-basic-auth", "")
		) {
			return Boolean(location.npmplus_auth_request_upstream);
		}
		return locations.some(
			(other) =>
				other.npmplus_auth_request?.replace("-send-basic-auth", "") ===
					location.npmplus_auth_request?.replace("-send-basic-auth", "") &&
				(other.npmplus_auth_request_upstream || "") !== (location.npmplus_auth_request_upstream || ""),
		);
	});
};

const replaceLocationsAndAccessLists = async (trx, proxyHostId, data) => {
	const insertAccessLists = async (locationId, accessListIds) => {
		if (accessListIds.length > 0) {
			await trx("npmplus_proxy_host_access_list").insert(
				accessListIds.map((access_list_id, position) => ({
					proxy_host_id: proxyHostId,
					location_id: locationId,
					access_list_id,
					position,
				})),
			);
		}
	};

	await trx("npmplus_proxy_host_access_list").where("proxy_host_id", proxyHostId).delete();
	await locationModel.query(trx).where("proxy_host_id", proxyHostId).delete();
	await insertAccessLists(0, data.npmplus_access_list_ids);
	for (const { id, npmplus_access_list_ids: accessListIds, ...location } of data.locations ?? []) {
		await insertAccessLists(
			(await locationModel.query(trx).insert({ ...location, proxy_host_id: proxyHostId })).id,
			accessListIds,
		);
	}
};

const cleanForwardOptions = (item) => {
	const scheme = item.forward_scheme ?? "http";
	if (scheme !== "empty") {
		if (!item.forward_host) throw new errs.ValidationError(`Forward host is required for the ${scheme} scheme`);
		if (!["http", "https"].includes(scheme)) {
			item.npmplus_disable_proxy_request_buffering = false;
			item.npmplus_proxy_response_buffering = "on_auto";
		}
		if (scheme === "path") {
			item.npmplus_upstream_compression = false;
		} else {
			item.npmplus_fancyindex = false;
			if (item.forward_host.startsWith("up_") && !upstreamPattern.test(item.forward_host)) {
				throw new errs.ValidationError(`${item.forward_host} is not a valid upstream`);
			}
			if (item.forward_host.startsWith("cu_") || item.forward_host.startsWith("up_")) item.forward_port = null;
		}
	}
	if (!item.npmplus_disable_crowdsec_appsec) item.npmplus_disable_proxy_request_buffering = false;
	if (["none", "global"].includes(item.npmplus_auth_request ?? "none")) item.npmplus_auth_request_upstream = "";
	if (item.npmplus_auth_request === "voidauth" && item.npmplus_auth_request_upstream?.startsWith("https://")) {
		throw new errs.ValidationError("VoidAuth upstreams only support http");
	}
};

const internalProxyHost = {
	/**
	 * @param   {Access}  access
	 * @param   {Object}  data
	 * @returns {Promise}
	 */
	create: async (access, data) => {
		let thisData = data;
		const createCertificate = thisData.certificate_id === "new";

		if (createCertificate) {
			delete thisData.certificate_id;
		} else if (thisData.certificate_id > 0) {
			await internalCertificate.get(access, { id: thisData.certificate_id, mtls: false });
		}
		if (thisData.npmplus_mtls_certificate_id > 0) {
			await internalCertificate.get(access, { id: thisData.npmplus_mtls_certificate_id, mtls: true });
		}

		access.can("proxy_hosts:manage");
		internalHost.checkCustomConfig(access, thisData);
		internalHost.checkForwardTarget(access, thisData);

		if (hasDuplicateDomains(thisData.domain_names)) {
			throw new errs.ValidationError("Domain names need to be unique");
		}

		// Get a list of the domain names and check each of them against existing records
		for (const domainName of thisData.domain_names) {
			if ((await internalHost.isHostnameTaken(domainName)).is_taken) {
				throw new errs.ValidationError(`${domainName} is already in use`);
			}
		}

		// At this point the domains should have been checked
		thisData.owner_user_id = access.token.getUserId(1);
		thisData = internalHost.cleanSslHstsData(createCertificate, thisData);
		thisData = internalProxyHostAccessList.cleanAccessListTypes(thisData);
		for (const item of [thisData, ...(thisData.locations ?? [])]) cleanForwardOptions(item);
		if (thisData.locations?.some(({ path }) => !path)) {
			throw new errs.ValidationError("Location paths can not be empty");
		}
		if (hasAuthRequestUpstreamConflict(thisData)) {
			throw new errs.ValidationError("Each auth request provider can only have one upstream");
		}
		await internalProxyHostAccessList.validateAccessLists(access, thisData);
		await internalProxyUpstream.validateReferences(
			access,
			[thisData, ...(thisData.locations ?? [])].flatMap(
				({ forward_scheme, forward_host, npmplus_auth_request_upstream }) => [
					forward_scheme === "path" ? undefined : forward_host,
					npmplus_auth_request_upstream,
				],
			),
		);

		if (createCertificate) {
			thisData.certificate_id = (await internalCertificate.createQuickCertificate(access, thisData)).id;
		}

		let row;
		try {
			await proxyHostModel.transaction(async (trx) => {
				const insertedRow = await proxyHostModel.query(trx).insertAndFetch(thisData);
				await replaceLocationsAndAccessLists(trx, insertedRow.id, thisData);
				row = await internalProxyHost.get(
					access,
					{
						id: insertedRow.id,
						expand: [
							"certificate",
							"access_lists.[clients,items]",
							"locations.access_lists.[clients,items]",
						],
					},
					trx,
				);

				// Configure nginx
				await internalNginx.configure(proxyHostModel, "proxy_host", row, { trx });
			});
		} catch (err) {
			if (createCertificate) err.certificate_id = thisData.certificate_id;
			if (row) {
				await internalProxyHostAccessList.delete(row);
				await internalNginx.deleteConfig("proxy_host", row);
			}
			throw err;
		}

		const savedRow = await internalProxyHost.get(access, { id: row.id });

		// Add to audit log
		await internalAuditLog.add(access, {
			action: "created",
			object_type: "proxy-host",
			meta: savedRow,
		});

		return savedRow;
	},

	/**
	 * @param  {Access}  access
	 * @param  {Object}  data
	 * @param  {Number}  data.id
	 * @return {Promise}
	 */
	update: async (access, data) => {
		let thisData = data;
		const existingRow = await internalProxyHost.get(access, {
			id: thisData.id,
			expand: ["access_lists", "locations.access_lists"],
		});
		const createCertificate = thisData.certificate_id === "new";

		if (createCertificate) {
			delete thisData.certificate_id;
		} else if (thisData.certificate_id > 0 && thisData.certificate_id !== existingRow.certificate_id) {
			await internalCertificate.get(access, { id: thisData.certificate_id, mtls: false });
		}
		if (
			thisData.npmplus_mtls_certificate_id > 0 &&
			thisData.npmplus_mtls_certificate_id !== existingRow.npmplus_mtls_certificate_id
		) {
			await internalCertificate.get(access, { id: thisData.npmplus_mtls_certificate_id, mtls: true });
		}

		access.can("proxy_hosts:manage");
		internalHost.checkCustomConfig(access, thisData, existingRow);
		internalHost.checkForwardTarget(access, thisData, existingRow);

		// Get a list of the domain names and check each of them against existing records
		if (thisData.domain_names !== undefined) {
			if (hasDuplicateDomains(thisData.domain_names)) {
				throw new errs.ValidationError("Domain names need to be unique");
			}
			for (const domainName of thisData.domain_names) {
				if ((await internalHost.isHostnameTaken(domainName, "proxy", thisData.id)).is_taken) {
					throw new errs.ValidationError(`${domainName} is already in use`);
				}
			}
		}

		thisData = internalHost.cleanSslHstsData(createCertificate, thisData, existingRow);
		thisData = internalProxyHostAccessList.cleanAccessListTypes(thisData);
		for (const item of [thisData, ...(thisData.locations ?? [])]) cleanForwardOptions(item);
		if (thisData.locations?.some(({ path }) => !path)) {
			throw new errs.ValidationError("Location paths can not be empty");
		}
		if (hasAuthRequestUpstreamConflict(thisData)) {
			throw new errs.ValidationError("Each auth request provider can only have one upstream");
		}
		await internalProxyHostAccessList.validateAccessLists(access, thisData, existingRow);
		await internalProxyUpstream.validateReferences(
			access,
			[thisData, ...(thisData.locations ?? [])].flatMap(
				({ forward_scheme, forward_host, npmplus_auth_request_upstream }) => [
					forward_scheme === "path" ? undefined : forward_host,
					npmplus_auth_request_upstream,
				],
			),
			[existingRow, ...existingRow.locations].flatMap(({ forward_host, npmplus_auth_request_upstream }) => [
				forward_host,
				npmplus_auth_request_upstream,
			]),
		);

		if (createCertificate) {
			const cert = await internalCertificate.createQuickCertificate(access, {
				...thisData,
				domain_names: thisData.domain_names || existingRow.domain_names,
			});

			// update host with cert id
			thisData.certificate_id = cert.id;
		}

		try {
			await proxyHostModel.transaction(async (trx) => {
				await proxyHostModel.query(trx).where({ id: thisData.id }).patch(thisData);
				await replaceLocationsAndAccessLists(trx, thisData.id, thisData);

				// Configure nginx
				await internalNginx.configure(
					proxyHostModel,
					"proxy_host",
					await internalProxyHost.get(
						access,
						{
							id: thisData.id,
							expand: [
								"certificate",
								"access_lists.[clients,items]",
								"locations.access_lists.[clients,items]",
							],
						},
						trx,
					),
					{ trx },
				);
			});
		} catch (err) {
			if (createCertificate) err.certificate_id = thisData.certificate_id;
			await internalNginx.configure(
				proxyHostModel,
				"proxy_host",
				await internalProxyHost.get(access, {
					id: thisData.id,
					expand: ["certificate", "access_lists.[clients,items]", "locations.access_lists.[clients,items]"],
				}),
			);
			throw err;
		}

		const savedRow = await internalProxyHost.get(access, { id: thisData.id });

		// Add to audit log
		await internalAuditLog.add(access, {
			action: "updated",
			object_type: "proxy-host",
			meta: savedRow,
		});

		return savedRow;
	},

	/**
	 * @param  {Access}   access
	 * @param  {Object}   data
	 * @param  {Number}   data.id
	 * @param  {Array}    [data.expand]
	 * @return {Promise}
	 */
	get: async (access, data, trx) => {
		access.can("proxy_hosts:view");

		const query = proxyHostModel
			.query(trx)
			.where("id", data.id)
			.allowGraph("[access_lists.[clients,items],certificate,locations.access_lists.[clients,items]]")
			.withGraphFetched("locations")
			.first();

		if (access.visibility !== "all") {
			query.andWhere("owner_user_id", access.token.getUserId(1));
		}

		if (data.expand) query.withGraphFetched(`[${data.expand.join(", ")}]`);

		const row = await query;
		if (!row?.id) {
			throw new errs.ItemNotFoundError(data.id);
		}

		return row;
	},

	/**
	 * @param {Access}  access
	 * @param {Object}  data
	 * @param {Number}  data.id
	 * @param {String}  [data.reason]
	 * @returns {Promise}
	 */
	delete: async (access, data) => {
		access.can("proxy_hosts:manage");

		const row = await internalProxyHost.get(access, { id: data.id });

		await proxyHostModel.transaction(async (trx) => {
			await trx("npmplus_proxy_host_access_list").where("proxy_host_id", row.id).delete();
			await locationModel.query(trx).where("proxy_host_id", row.id).delete();
			await proxyHostModel.query(trx).deleteById(row.id);
		});

		try {
			// Delete Nginx Config
			await internalNginx.deleteConfig("proxy_host", row);

			await internalProxyHostAccessList.delete(row);
			await internalNginx.reload();
		} finally {
			// Add to audit log
			await internalAuditLog.add(access, {
				action: "deleted",
				object_type: "proxy-host",
				meta: row,
			});
		}

		return row;
	},

	/**
	 * @param {Access}  access
	 * @param {Object}  data
	 * @param {Number}  data.id
	 * @param {String}  [data.reason]
	 * @returns {Promise}
	 */
	enable: async (access, data) => {
		access.can("proxy_hosts:manage");

		const row = await internalProxyHost.get(access, {
			id: data.id,
			expand: ["certificate", "access_lists.[clients,items]", "locations.access_lists.[clients,items]"],
		});
		if (row.enabled) {
			throw new errs.ValidationError("Host is already enabled");
		}

		for (const domainName of row.domain_names) {
			if ((await internalHost.isHostnameTaken(domainName)).is_taken) {
				throw new errs.ValidationError(`${domainName} is already in use by an active host`);
			}
		}

		row.enabled = 1;

		await proxyHostModel.query().where("id", row.id).patch({
			enabled: 1,
		});

		let savedRow;
		try {
			// Configure nginx
			await internalNginx.configure(proxyHostModel, "proxy_host", row);
		} finally {
			savedRow = await internalProxyHost.get(access, { id: row.id });

			// Add to audit log
			await internalAuditLog.add(access, {
				action: "enabled",
				object_type: "proxy-host",
				meta: savedRow,
			});
		}

		return savedRow;
	},

	/**
	 * @param {Access}  access
	 * @param {Object}  data
	 * @param {Number}  data.id
	 * @param {String}  [data.reason]
	 * @returns {Promise}
	 */
	disable: async (access, data) => {
		access.can("proxy_hosts:manage");

		const row = await internalProxyHost.get(access, { id: data.id });
		if (!row.enabled) {
			throw new errs.ValidationError("Host is already disabled");
		}

		await proxyHostModel.query().where("id", row.id).patch({
			enabled: 0,
		});

		let savedRow;
		try {
			// Delete Nginx Config
			await internalNginx.deleteConfig("proxy_host", row);
			await internalNginx.reload();
		} finally {
			savedRow = await internalProxyHost.get(access, { id: row.id });

			// Add to audit log
			await internalAuditLog.add(access, {
				action: "disabled",
				object_type: "proxy-host",
				meta: savedRow,
			});
		}

		return savedRow;
	},

	/**
	 * All Hosts
	 *
	 * @param   {Access}  access
	 * @param   {Array}   [expand]
	 * @returns {Promise}
	 */
	getAll: (access, expand) => {
		access.can("proxy_hosts:view");

		const query = proxyHostModel
			.query()
			.groupBy("id")
			.allowGraph("[owner,access_lists,certificate,mtls_certificate,locations.access_lists]")
			.withGraphFetched("[access_lists, locations.access_lists]")
			.orderBy(castJsonIfNeed("domain_names"), "ASC");

		if (access.visibility !== "all") {
			query.andWhere("owner_user_id", access.token.getUserId(1));
		}

		if (expand) {
			query
				.withGraphFetched(`[${expand.join(", ")}]`)
				.modifyGraph("owner", (builder) => builder.select("id", "name", "avatar"));
		}

		return query;
	},

	/**
	 * Report use
	 *
	 * @param   {Access}  access
	 * @returns {Promise}
	 */
	getCount: (access) => {
		try {
			access.can("proxy_hosts:view");
		} catch {
			return 0;
		}

		const query = proxyHostModel.query();

		if (access.visibility !== "all") {
			query.andWhere("owner_user_id", access.token.getUserId(1));
		}

		return query.resultSize();
	},
};

export default internalProxyHost;
