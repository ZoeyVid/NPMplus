import { migrate as logger } from "../logger.js";

const migrateName = "session_jti";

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

	await knex("npmplus_session").delete();
	await knex.schema.alterTable("npmplus_session", (table) => {
		table.string("jti").notNull();
		table.string("prev_jti").notNull().defaultTo("");
	});

	logger.info(`[${migrateName}] npmplus_session Table altered`);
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
