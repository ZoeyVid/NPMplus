import { writeFile } from "node:fs/promises";
import db from "../db.js";
import errs from "../lib/error.js";
import utils from "../lib/utils.js";
import { nginx as logger } from "../logger.js";
import proxyHostModel from "../models/proxy_host.js";
import proxyUpstreamModel from "../models/proxy_upstream.js";
import proxyUpstreamServerModel from "../models/proxy_upstream_server.js";
import streamModel from "../models/stream.js";
import streamUpstreamModel from "../models/stream_upstream.js";
import streamUpstreamServerModel from "../models/stream_upstream_server.js";
import internalAuditLog from "./audit-log.js";
import internalNginx from "./nginx.js";

const referencePattern = /^(?:https?:\/\/)?up_(?<id>\d+)(?:\/|$)/u;
const ipPattern = /^(?:(?:[0-9]{1,3}\.){3}[0-9]{1,3}|\[[0-9a-fA-F:]+\])$/u;
const authRequestEnvPattern = /^AUTH_REQUEST_\w+_UPSTREAM$/u;

const getUpstreamId = (value) => Number(referencePattern.exec(value)?.groups.id);

const getHostIds = (references, upstreamId) => {
	const hostIds = new Set();
	for (const [hostId, value] of references) {
		if (getUpstreamId(value) === upstreamId) hostIds.add(hostId);
	}
	return hostIds;
};

const checkUpstreamData = (access, data, existingData = {}) => {
	const combinedData = { method: "round_robin", ...existingData, ...data };

	if (combinedData.method === "hash" && !combinedData.hash_key) {
		throw new errs.ValidationError("Hash needs a key");
	}

	if (combinedData.sticky_cookie && !combinedData.sticky_cookie_name) {
		throw new errs.ValidationError("Sticky cookie needs a name");
	}

	if (
		combinedData.servers.some(({ backup }) => backup) &&
		!["round_robin", "least_conn", "least_time"].includes(combinedData.method)
	) {
		throw new errs.ValidationError("Backup servers are only allowed with round robin, least conn and least time");
	}

	if (combinedData.servers.some(({ drain }) => drain) && !combinedData.sticky_cookie) {
		throw new errs.ValidationError("Drain is only allowed with sticky cookie");
	}

	for (const server of combinedData.servers) {
		if (server.host.startsWith("unix:") && !existingData.servers?.some(({ host }) => host === server.host)) {
			access.canAdmin();
		}
	}
};

const createInternalUpstream = ({
	type,
	model,
	serverModel,
	countField,
	hostsField,
	getReferences,
	hostModel,
	hostType,
	hostColumns,
	hostGraph,
}) => {
	const internalUpstream = {
		/**
		 * @param   {Access}  access
		 * @param   {Object}  data
		 * @returns {Promise}
		 */
		create: async (access, data) => {
			checkUpstreamData(access, data);

			access.can(`npmplus_${type}_upstreams:manage`);

			const { servers, ...thisData } = data;
			thisData.owner_user_id = access.token.getUserId(1);

			let row;
			try {
				await model.transaction(async (trx) => {
					const { id } = await model.query(trx).insertAndFetch(thisData);
					for (const [position, server] of servers.entries()) {
						await serverModel.query(trx).insert({ ...server, upstream_id: id, position });
					}
					row = await internalUpstream.get(access, { id }, trx);

					// Configure nginx
					await internalUpstream.configure(row, { trx });
				});
			} catch (err) {
				if (row) await internalNginx.deleteConfig(`${type}_upstream`, row);
				throw err;
			}

			const savedRow = await internalUpstream.get(access, { id: row.id });

			// Add to audit log
			await internalAuditLog.add(access, {
				action: "created",
				object_type: `${type}-upstream`,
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
			const existingRow = await internalUpstream.get(access, { id: data.id });
			checkUpstreamData(access, data, existingRow);

			access.can(`npmplus_${type}_upstreams:manage`);

			const { servers, ...thisData } = data;

			try {
				await model.transaction(async (trx) => {
					await model.query(trx).where({ id: thisData.id }).patch(thisData);
					if (servers) {
						await serverModel.query(trx).delete().where("upstream_id", thisData.id);
						for (const [position, server] of servers.entries()) {
							await serverModel.query(trx).insert({ ...server, upstream_id: thisData.id, position });
						}
					}

					// Configure nginx
					await internalUpstream.configure(await internalUpstream.get(access, { id: thisData.id }, trx), {
						trx,
					});
				});
			} catch (err) {
				await internalUpstream.configure(await internalUpstream.get(access, { id: thisData.id }));
				throw err;
			}

			const savedRow = await internalUpstream.get(access, { id: thisData.id });
			const offlineHosts = await hostModel
				.query()
				.whereIn("id", [...getHostIds(await getReferences(), thisData.id)])
				.where("npmplus_nginx_online", 0)
				.withGraphFetched(hostGraph);

			try {
				if (offlineHosts.length > 0) {
					for (const host of offlineHosts) {
						await internalNginx.configure(hostModel, hostType, host, { skipReload: true });
					}
					await internalNginx.reload();
				}
			} finally {
				// Add to audit log
				await internalAuditLog.add(access, {
					action: "updated",
					object_type: `${type}-upstream`,
					meta: savedRow,
				});
			}

			return savedRow;
		},

		/**
		 * @param  {Access}   access
		 * @param  {Object}   data
		 * @param  {Number}   data.id
		 * @return {Promise}
		 */
		get: async (access, data, trx) => {
			access.can(`npmplus_${type}_upstreams:view`);

			const query = model
				.query(trx)
				.where("id", data.id)
				.allowGraph("[servers]")
				.withGraphFetched("servers")
				.first();

			if (access.visibility !== "all") {
				query.andWhere("owner_user_id", access.token.getUserId(1));
			}

			if (data.expand) query.withGraphFetched(`[${data.expand.join(", ")}]`);

			const row = await query;
			if (!row?.id) {
				throw new errs.ItemNotFoundError(data.id);
			}

			row[countField] = getHostIds(await getReferences(trx), row.id).size;

			return row;
		},

		/**
		 * @param {Access}  access
		 * @param {Object}  data
		 * @param {Number}  data.id
		 * @returns {Promise}
		 */
		delete: async (access, data) => {
			access.can(`npmplus_${type}_upstreams:manage`);

			const row = await internalUpstream.get(access, { id: data.id });

			if (row[countField] > 0) {
				throw new errs.ValidationError("Upstream is still in use");
			}

			if (type === "proxy") {
				const envs = Object.keys(process.env).filter(
					(name) => authRequestEnvPattern.test(name) && getUpstreamId(process.env[name]) === row.id,
				);
				if (envs.length > 0) {
					throw new errs.ValidationError(`Upstream is still in use by ${envs.join(", ")}`);
				}
			}

			await model.transaction(async (trx) => {
				await serverModel.query(trx).delete().where("upstream_id", row.id);
				await model.query(trx).deleteById(row.id);
			});

			try {
				// Delete Nginx Config
				await internalNginx.deleteConfig(`${type}_upstream`, row);
				await internalNginx.reload();
			} finally {
				// Add to audit log
				await internalAuditLog.add(access, {
					action: "deleted",
					object_type: `${type}-upstream`,
					meta: row,
				});
			}

			return row;
		},

		/**
		 * @param   {Access}  access
		 * @param   {Array}   [expand]
		 * @returns {Promise}
		 */
		getAll: async (access, expand) => {
			access.can(`npmplus_${type}_upstreams:view`);

			const query = model
				.query()
				.allowGraph("[owner,servers]")
				.withGraphFetched("servers")
				.orderBy("name", "ASC");

			if (access.visibility !== "all") {
				query.andWhere("owner_user_id", access.token.getUserId(1));
			}

			if (expand?.includes("owner")) {
				query
					.withGraphFetched("owner")
					.modifyGraph("owner", (builder) => builder.select("id", "name", "avatar"));
			}

			const rows = await query;
			const references = await getReferences();
			const hosts = expand?.includes(hostsField) && (await hostModel.query().select(hostColumns));
			for (const row of rows) {
				const hostIds = getHostIds(references, row.id);
				row[countField] = hostIds.size;
				if (hosts) row[hostsField] = hosts.filter(({ id }) => hostIds.has(id));
			}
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
				access.can(`npmplus_${type}_upstreams:view`);
			} catch {
				return 0;
			}

			const query = model.query();

			if (access.visibility !== "all") {
				query.andWhere("owner_user_id", access.token.getUserId(1));
			}

			return query.resultSize();
		},

		/**
		 * @param   {Access}  access
		 * @param   {Array}   values
		 * @param   {Array}   [existingValues]
		 * @returns {Promise}
		 */
		validateReferences: async (access, values, existingValues = []) => {
			const ids = new Set(
				values
					.filter((value) => !existingValues.includes(value))
					.map(getUpstreamId)
					.filter(Boolean),
			);
			if (ids.size === 0) return;

			const query = model
				.query()
				.whereIn("id", [...ids])
				.select("id");

			if (access.visibility !== "all") {
				query.andWhere("owner_user_id", access.token.getUserId(1));
			}

			if ((await query).length !== ids.size) {
				throw new errs.ValidationError("One or more selected upstreams no longer exist");
			}
		},

		/**
		 * @param   {Object}   row
		 * @param   {Object}   [options]
		 * @param   {Boolean}  [options.skipReload]
		 * @param   {Object}   [options.trx]
		 * @returns {Promise}
		 */
		configure: async (row, { skipReload = false, trx } = {}) => {
			let status = {};

			await internalNginx.deleteConfig(`${type}_upstream`, row);

			try {
				const config = await utils.renderEngine.renderFile("upstream.conf", {
					...row,
					type,
					zone_size: await utils.getZoneSize(row.servers),
					hash_key: JSON.stringify(utils.assertNginxValue(row.hash_key, true)),
					servers: row.servers.map((server) => ({
						...server,
						resolve: !server.host.startsWith("unix:") && !ipPattern.test(server.host),
					})),
				});
				await writeFile(internalNginx.getConfigName(`${type}_upstream`, row.id), utils.reindent(config), {
					encoding: "utf8",
				});
				await (skipReload ? utils.execFile("nginx", ["-tq"]) : internalNginx.reload());
				status = { nginx_online: true, nginx_err: "" };

				await model.query(trx).where("id", row.id).patch(status);
			} catch (err) {
				if (trx) throw err;
				logger.error(err.message);

				// config is bad, update status and rename config
				status = { nginx_online: false, nginx_err: err.message };

				await model.query().where("id", row.id).patch(status);

				await internalNginx.renameConfigAsError(`${type}_upstream`, row);
				if (!skipReload) await internalNginx.reload();
			}

			return status;
		},
	};

	return internalUpstream;
};

const internalProxyUpstream = createInternalUpstream({
	type: "proxy",
	model: proxyUpstreamModel,
	serverModel: proxyUpstreamServerModel,
	countField: "proxy_host_count",
	hostsField: "proxy_hosts",
	hostModel: proxyHostModel,
	hostType: "proxy_host",
	hostColumns: ["id", "domain_names"],
	hostGraph: "[access_lists.[clients,items],certificate,locations.access_lists.[clients,items]]",
	getReferences: async (trx) =>
		[
			...(await (trx ?? db())("proxy_host").select(
				"id",
				"forward_scheme",
				"forward_host",
				"npmplus_auth_request",
				"npmplus_auth_request_upstream",
			)),
			...(await (trx ?? db())("npmplus_location").select(
				"proxy_host_id as id",
				"forward_scheme",
				"forward_host",
				"npmplus_auth_request",
				"npmplus_auth_request_upstream",
			)),
		].flatMap((row) => [
			[row.id, ["path", "empty"].includes(row.forward_scheme) ? undefined : row.forward_host],
			[
				row.id,
				row.npmplus_auth_request_upstream ||
					process.env[
						`AUTH_REQUEST_${row.npmplus_auth_request.replace("-send-basic-auth", "").toUpperCase()}_UPSTREAM`
					],
			],
		]),
});

const internalStreamUpstream = createInternalUpstream({
	type: "stream",
	model: streamUpstreamModel,
	serverModel: streamUpstreamServerModel,
	countField: "stream_count",
	hostsField: "streams",
	hostModel: streamModel,
	hostType: "stream",
	hostColumns: ["id", "incoming_port", "npmplus_name"],
	hostGraph: "certificate",
	getReferences: async (trx) =>
		(await (trx ?? db())("stream").select("id", "forwarding_host")).map(({ id, forwarding_host }) => [
			id,
			forwarding_host,
		]),
});

export { internalProxyUpstream, internalStreamUpstream };
