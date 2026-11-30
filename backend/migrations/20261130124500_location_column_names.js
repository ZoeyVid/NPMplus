import { migrate as logger } from "../logger.js";

const migrateName = "location_column_names";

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

	await knex.schema.alterTable("npmplus_location", (table) => {
		table.renameColumn("npmplus_enabled", "enabled");
		table.renameColumn("advanced_config", "npmplus_location_config");
	});

	logger.info(`[${migrateName}] npmplus_location Table altered`);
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
