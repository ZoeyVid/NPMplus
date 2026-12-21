import { migrate as logger } from "../logger.js";

const migrateName = "access_list_geo";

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

	await knex.schema.table("access_list", (access_list) => {
		access_list.string("npmplus_geo_mode").notNull().defaultTo("deny");
		access_list.json("npmplus_geo_countries").notNull().defaultTo([]);
		access_list.integer("npmplus_geo_allow_unknown").notNull().defaultTo(1);
		access_list.integer("npmplus_geo_status").notNull().defaultTo(444);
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
