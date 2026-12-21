import errs from "../lib/error.js";
import { assertPrivilegedNginxFields } from "../lib/nginx-privilege.js";
import streamModel from "../models/stream.js";
import internalAuditLog from "./audit-log.js";
import internalCertificate from "./certificate.js";
import internalHost from "./host.js";
import internalNginx from "./nginx.js";
import { internalStreamUpstream } from "./upstream.js";

const upstreamPattern = /^up_\d+$/u;

/**
 * A stream port must be a single valid port, must not collide with the ports
 * NPMplus listens on itself and must not be taken by another stream
 * @param {String|Number} incomingPort
 * @param {Number} [ownId] id of the stream being updated, ignored when creating
 */
const validateIncomingPort = async (incomingPort, ownId) => {
	const port = Number.parseInt(incomingPort, 10);
	if (Number.isNaN(port) || String(port) !== String(incomingPort).trim() || port < 1 || port > 65535) {
		throw new errs.ValidationError("Incoming port must be a single port between 1 and 65535");
	}

	const reserved = [process.env.HTTP_PORT, process.env.HTTPS_PORT, process.env.NPM_PORT]
		.map((p) => Number.parseInt(p, 10))
		.filter((p) => p === port);
	if (reserved.length > 0) {
		throw new errs.ValidationError(`Incoming port ${port} is reserved for NPMplus itself`);
	}

	const rows = await streamModel.query().where("is_deleted", 0).select("id", "incoming_port");
	if (rows.some((row) => row.id !== ownId && Number.parseInt(row.incoming_port, 10) === port)) {
		throw new errs.ValidationError(`Incoming port ${port} is already used by another stream`);
	}
};
const cleanStreamData = (data, existingData) => {
	const combinedData = { ...existingData, ...data };

	if (!combinedData.tcp_forwarding && !combinedData.udp_forwarding) {
		throw new errs.ValidationError("TCP or UDP forwarding needs to be enabled");
	}

	if (combinedData.udp_forwarding) {
		combinedData.npmplus_proxy_tls = false;
		if (combinedData.npmplus_proxy_protocol_forwarding === 1) combinedData.npmplus_proxy_protocol_forwarding = 2;
		combinedData.certificate_id = null;
	}

	if (combinedData.certificate_id === "new" && !combinedData.npmplus_dns_provider) {
		throw new errs.ValidationError("New certificates for streams require the DNS challenge");
	}

	if (combinedData.certificate_id !== "new" && !Number.isInteger(combinedData.certificate_id)) {
		combinedData.npmplus_mtls_certificate_id = null;
	}

	if (!(combinedData.npmplus_mtls_certificate_id > 0)) {
		combinedData.npmplus_mtls_verify_client_optional = false;
	}

	if (combinedData.forwarding_host.startsWith("up_") && !upstreamPattern.test(combinedData.forwarding_host)) {
		throw new errs.ValidationError(`${combinedData.forwarding_host} is not a valid upstream`);
	}
	if (combinedData.forwarding_host.startsWith("cu_") || combinedData.forwarding_host.startsWith("up_")) {
		combinedData.forwarding_port = "";
	}

	return combinedData;
};

const internalStream = {
	/**
	 * @param   {Access}  access
	 * @param   {Object}  data
	 * @returns {Promise}
	 */
	create: async (access, data) => {
		const thisData = cleanStreamData(data);
		const createCertificate = thisData.certificate_id === "new";

		if (createCertificate) {
			delete thisData.certificate_id;
		} else if (thisData.certificate_id > 0) {
			await internalCertificate.get(access, { id: thisData.certificate_id, mtls: false });
		}
		if (thisData.npmplus_mtls_certificate_id > 0) {
			await internalCertificate.get(access, { id: thisData.npmplus_mtls_certificate_id, mtls: true });
		}

		access.can("streams:manage");
		internalHost.checkCustomConfig(access, thisData);
		internalHost.checkForwardTarget(access, thisData);
		await assertPrivilegedNginxFields(access, thisData);
		await validateIncomingPort(thisData.incoming_port);
		await internalStreamUpstream.validateReferences(access, [thisData.forwarding_host]);

		thisData.owner_user_id = access.token.getUserId(1);

		if (createCertificate) {
			thisData.certificate_id = (await internalCertificate.createQuickCertificate(access, thisData)).id;
		}

		let row;
		try {
			await streamModel.transaction(async (trx) => {
				row = await internalStream.get(
					access,
					{ id: (await streamModel.query(trx).insertAndFetch(thisData)).id, expand: ["certificate"] },
					trx,
				);

				// Configure nginx
				await internalNginx.configure(streamModel, "stream", row, { trx });
			});
		} catch (err) {
			if (createCertificate) err.certificate_id = thisData.certificate_id;
			if (row) await internalNginx.deleteConfig("stream", row);
			throw err;
		}

		const savedRow = await internalStream.get(access, { id: row.id });

		// Add to audit log
		await internalAuditLog.add(access, {
			action: "created",
			object_type: "stream",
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
		const existingRow = await internalStream.get(access, { id: data.id });

		const thisData = cleanStreamData(data, existingRow);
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

		access.can("streams:manage");
		internalHost.checkCustomConfig(access, thisData, existingRow);
		internalHost.checkForwardTarget(access, thisData, existingRow);
		await assertPrivilegedNginxFields(access, thisData, existingRow);
		if (typeof thisData.incoming_port !== "undefined") {
			await validateIncomingPort(thisData.incoming_port, thisData.id);
		}
		await internalStreamUpstream.validateReferences(
			access,
			[thisData.forwarding_host],
			[existingRow.forwarding_host],
		);

		if (createCertificate) {
			const cert = await internalCertificate.createQuickCertificate(access, thisData);

			// update host with cert id
			thisData.certificate_id = cert.id;
		}

		try {
			await streamModel.transaction(async (trx) => {
				await streamModel.query(trx).where({ id: thisData.id }).patch(thisData);

				// Configure nginx
				await internalNginx.configure(
					streamModel,
					"stream",
					await internalStream.get(access, { id: thisData.id, expand: ["certificate"] }, trx),
					{ trx },
				);
			});
		} catch (err) {
			if (createCertificate) err.certificate_id = thisData.certificate_id;
			await internalNginx.configure(
				streamModel,
				"stream",
				await internalStream.get(access, { id: thisData.id, expand: ["certificate"] }),
			);
			throw err;
		}

		const savedRow = await internalStream.get(access, { id: thisData.id });

		// Add to audit log
		await internalAuditLog.add(access, {
			action: "updated",
			object_type: "stream",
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
		access.can("streams:view");

		const query = streamModel.query(trx).where("id", data.id).allowGraph("[certificate]").first();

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
		access.can("streams:manage");

		const row = await internalStream.get(access, { id: data.id });

		await streamModel.query().deleteById(row.id);

		try {
			// Delete Nginx Config
			await internalNginx.deleteConfig("stream", row);
			await internalNginx.reload();
		} finally {
			// Add to audit log
			await internalAuditLog.add(access, {
				action: "deleted",
				object_type: "stream",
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
		access.can("streams:manage");

		const row = await internalStream.get(access, {
			id: data.id,
			expand: ["certificate"],
		});
		if (row.enabled) {
			throw new errs.ValidationError("Stream is already enabled");
		}

		row.enabled = 1;

		await streamModel.query().where("id", row.id).patch({
			enabled: 1,
		});

		let savedRow;
		try {
			// Configure nginx
			await internalNginx.configure(streamModel, "stream", row);
		} finally {
			savedRow = await internalStream.get(access, { id: row.id });

			// Add to audit log
			await internalAuditLog.add(access, {
				action: "enabled",
				object_type: "stream",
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
		access.can("streams:manage");

		const row = await internalStream.get(access, { id: data.id });
		if (!row.enabled) {
			throw new errs.ValidationError("Stream is already disabled");
		}

		await streamModel.query().where("id", row.id).patch({
			enabled: 0,
		});

		let savedRow;
		try {
			// Delete Nginx Config
			await internalNginx.deleteConfig("stream", row);
			await internalNginx.reload();
		} finally {
			savedRow = await internalStream.get(access, { id: row.id });

			// Add to audit log
			await internalAuditLog.add(access, {
				action: "disabled",
				object_type: "stream",
				meta: savedRow,
			});
		}

		return savedRow;
	},

	/**
	 * All Streams
	 *
	 * @param   {Access}  access
	 * @param   {Array}   [expand]
	 * @returns {Promise}
	 */
	getAll: (access, expand) => {
		access.can("streams:view");

		const query = streamModel
			.query()
			.groupBy("id")
			.allowGraph("[owner,certificate,mtls_certificate]")
			.orderBy("incoming_port", "ASC");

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
			access.can("streams:view");
		} catch {
			return 0;
		}

		const query = streamModel.query();

		if (access.visibility !== "all") {
			query.andWhere("owner_user_id", access.token.getUserId(1));
		}

		return query.resultSize();
	},
};

export default internalStream;
