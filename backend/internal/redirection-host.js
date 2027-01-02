import errs from "../lib/error.js";
import { castJsonIfNeed, hasDuplicateDomains } from "../lib/helpers.js";
import redirectionHostModel from "../models/redirection_host.js";
import internalAuditLog from "./audit-log.js";
import internalCertificate from "./certificate.js";
import internalHost from "./host.js";
import internalNginx from "./nginx.js";

const internalRedirectionHost = {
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

		access.can("redirection_hosts:manage");
		internalHost.checkCustomConfig(access, thisData);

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

		if (createCertificate) {
			thisData.certificate_id = (await internalCertificate.createQuickCertificate(access, thisData)).id;
		}

		let row;
		try {
			await redirectionHostModel.transaction(async (trx) => {
				row = await internalRedirectionHost.get(
					access,
					{
						id: (await redirectionHostModel.query(trx).insertAndFetch(thisData)).id,
						expand: ["certificate"],
					},
					trx,
				);

				// Configure nginx
				await internalNginx.configure(redirectionHostModel, "redirection_host", row, { trx });
			});
		} catch (err) {
			if (createCertificate) err.certificate_id = thisData.certificate_id;
			if (row) await internalNginx.deleteConfig("redirection_host", row);
			throw err;
		}

		const savedRow = await internalRedirectionHost.get(access, { id: row.id });

		// Add to audit log
		await internalAuditLog.add(access, {
			action: "created",
			object_type: "redirection-host",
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
		const existingRow = await internalRedirectionHost.get(access, { id: thisData.id });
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

		access.can("redirection_hosts:manage");
		internalHost.checkCustomConfig(access, thisData, existingRow);

		// Get a list of the domain names and check each of them against existing records
		if (thisData.domain_names !== undefined) {
			if (hasDuplicateDomains(thisData.domain_names)) {
				throw new errs.ValidationError("Domain names need to be unique");
			}
			for (const domainName of thisData.domain_names) {
				if ((await internalHost.isHostnameTaken(domainName, "redirection", thisData.id)).is_taken) {
					throw new errs.ValidationError(`${domainName} is already in use`);
				}
			}
		}

		if (createCertificate) {
			const cert = await internalCertificate.createQuickCertificate(access, {
				...thisData,
				domain_names: thisData.domain_names || existingRow.domain_names,
			});

			// update host with cert id
			thisData.certificate_id = cert.id;
		}

		thisData = internalHost.cleanSslHstsData(createCertificate, thisData, existingRow);

		try {
			await redirectionHostModel.transaction(async (trx) => {
				await redirectionHostModel.query(trx).where({ id: thisData.id }).patch(thisData);

				// Configure nginx
				await internalNginx.configure(
					redirectionHostModel,
					"redirection_host",
					await internalRedirectionHost.get(access, { id: thisData.id, expand: ["certificate"] }, trx),
					{ trx },
				);
			});
		} catch (err) {
			if (createCertificate) err.certificate_id = thisData.certificate_id;
			await internalNginx.configure(
				redirectionHostModel,
				"redirection_host",
				await internalRedirectionHost.get(access, { id: thisData.id, expand: ["certificate"] }),
			);
			throw err;
		}

		const savedRow = await internalRedirectionHost.get(access, { id: thisData.id });

		// Add to audit log
		await internalAuditLog.add(access, {
			action: "updated",
			object_type: "redirection-host",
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
		access.can("redirection_hosts:view");

		const query = redirectionHostModel.query(trx).where("id", data.id).allowGraph("[certificate]").first();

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
		access.can("redirection_hosts:manage");

		const row = await internalRedirectionHost.get(access, { id: data.id });

		await redirectionHostModel.query().deleteById(row.id);

		try {
			// Delete Nginx Config
			await internalNginx.deleteConfig("redirection_host", row);
			await internalNginx.reload();
		} finally {
			// Add to audit log
			await internalAuditLog.add(access, {
				action: "deleted",
				object_type: "redirection-host",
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
		access.can("redirection_hosts:manage");

		const row = await internalRedirectionHost.get(access, {
			id: data.id,
			expand: ["certificate"],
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

		await redirectionHostModel.query().where("id", row.id).patch({
			enabled: 1,
		});

		let savedRow;
		try {
			// Configure nginx
			await internalNginx.configure(redirectionHostModel, "redirection_host", row);
		} finally {
			savedRow = await internalRedirectionHost.get(access, { id: row.id });

			// Add to audit log
			await internalAuditLog.add(access, {
				action: "enabled",
				object_type: "redirection-host",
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
		access.can("redirection_hosts:manage");

		const row = await internalRedirectionHost.get(access, { id: data.id });
		if (!row.enabled) {
			throw new errs.ValidationError("Host is already disabled");
		}

		await redirectionHostModel.query().where("id", row.id).patch({
			enabled: 0,
		});

		let savedRow;
		try {
			// Delete Nginx Config
			await internalNginx.deleteConfig("redirection_host", row);
			await internalNginx.reload();
		} finally {
			savedRow = await internalRedirectionHost.get(access, { id: row.id });

			// Add to audit log
			await internalAuditLog.add(access, {
				action: "disabled",
				object_type: "redirection-host",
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
		access.can("redirection_hosts:view");

		const query = redirectionHostModel
			.query()
			.groupBy("id")
			.allowGraph("[owner,certificate,mtls_certificate]")
			.orderBy(castJsonIfNeed("domain_names"), "ASC");

		if (access.visibility !== "all") {
			query.andWhere("owner_user_id", access.token.getUserId(1));
		}

		if (expand) {
			query
				.withGraphFetched(`[${expand.join(", ")}]`)
				.modifyGraph("owner", (builder) => builder.select("id", "name", "avatar"))
				.modifyGraph("[certificate, mtls_certificate]", (builder) =>
					builder.select("id", "provider", "nice_name", "domain_names", "expires_on", "npmplus_dns_provider"),
				);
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
			access.can("redirection_hosts:view");
		} catch {
			return 0;
		}

		const query = redirectionHostModel.query();

		if (access.visibility !== "all") {
			query.andWhere("owner_user_id", access.token.getUserId(1));
		}

		return query.resultSize();
	},
};

export default internalRedirectionHost;
