import { raw } from "objection";
import errs from "../lib/error.js";
import { castJsonIfNeed } from "../lib/helpers.js";
import auditLogModel from "../models/audit-log.js";

const internalAuditLog = {
	/**
	 * All logs
	 *
	 * @param   {Access}  access
	 * @param   {Object}  data
	 * @param   {Array}   [data.expand]
	 * @param   {String}  [data.query]
	 * @param   {Number}  data.page
	 * @param   {Number}  data.page_size
	 * @returns {Promise}
	 */
	getAll: (access, data) => {
		access.canAdmin();

		const query = auditLogModel
			.query()
			.orderBy("id", "DESC")
			.page(data.page ?? 0, data.page_size ?? 25)
			.allowGraph("[user]");

		if (data.query) {
			query
				.whereILike("object_type", `%${data.query}%`)
				.orWhereILike("action", `%${data.query}%`)
				.orWhereILike("npmplus_ip", `%${data.query}%`)
				.orWhereILike("npmplus_user_agent", `%${data.query}%`)
				.orWhereILike(raw("lower(??)", castJsonIfNeed("meta")), `%${data.query.toLowerCase()}%`);
		}

		if (data.expand) query.withGraphFetched(`[${data.expand.join(", ")}]`);

		return query;
	},

	/**
	 * @param  {Access}   access
	 * @param  {Object}   [data]
	 * @param  {Integer}  [data.id]          Defaults to the token user
	 * @param  {Array}    [data.expand]
	 * @return {Promise}
	 */
	get: async (access, data) => {
		access.canAdmin();

		const query = auditLogModel.query().andWhere("id", data.id).allowGraph("[user]").first();

		if (data.expand) query.withGraphFetched(`[${data.expand.join(", ")}]`);

		const row = await query;
		if (!row?.id) {
			throw new errs.ItemNotFoundError(data.id);
		}

		return row;
	},

	/**
	 * This method should not be publicly used, it doesn't check certain things. It will be assumed
	 * that permission to add to audit log is already considered, however the access token is used for
	 * default user id determination.
	 *
	 * @param   {Access}   access
	 * @param   {Object}   data
	 * @param   {String}   data.action
	 * @param   {Number}   [data.user_id]
	 * @param   {Number}   [data.object_type]
	 * @param   {Object}   [data.meta]
	 * @returns {Promise}
	 */
	add: (access, data) => {
		data.user_id ||= access.token.getUserId(1);

		if (!data.action) throw new errs.InternalValidationError("Audit log entry must contain an Action");

		// Make sure at least 1 of the IDs are set and action
		return auditLogModel.query().insert({
			user_id: data.user_id,
			action: data.action,
			object_type: data.object_type,
			meta: data.meta,
			npmplus_ip: access.client?.ip ?? "",
			npmplus_user_agent: access.client?.user_agent ?? "",
		});
	},
};

export default internalAuditLog;
