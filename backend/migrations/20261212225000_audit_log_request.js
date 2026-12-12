import { migrate as logger } from "../logger.js";

const migrateName = "audit_log_request";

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

	await knex.schema.alterTable("audit_log", (table) => {
		table.string("npmplus_ip").notNull().defaultTo("");
		table.text("npmplus_user_agent").notNull().defaultTo("");
	});

	logger.info(`[${migrateName}] audit_log Table altered`);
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
