import { migrate as logger } from "../logger.js";

const migrateName = "group_columns";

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

	for (const tableName of [
		"proxy_host",
		"redirection_host",
		"dead_host",
		"stream",
		"npmplus_proxy_upstream",
		"npmplus_stream_upstream",
	]) {
		await knex.schema.alterTable(tableName, (table) => {
			table.renameColumn("npmplus_directory", "npmplus_group");
		});

		logger.info(`[${migrateName}] ${tableName} Table altered`);
	}

	await knex.schema.alterTable("access_list", (table) => {
		table.string("npmplus_group").notNull().defaultTo("");
	});

	logger.info(`[${migrateName}] access_list Table altered`);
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
