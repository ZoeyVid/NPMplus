import { migrate as logger } from "../logger.js";

const migrateName = "sessions";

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

	await knex.schema.createTable("npmplus_session", (table) => {
		table.string("id", 16).primary();
		table.dateTime("created_on").notNull();
		table.dateTime("modified_on").notNull();
		table.dateTime("expires_on").notNull();
		table.integer("user_id").notNull().unsigned().index();
		table.string("method").notNull();
		table.string("ip").notNull();
		table.text("user_agent").notNull();
	});

	logger.info(`[${migrateName}] npmplus_session Table created`);

	await knex.schema.table("user", (user) => {
		user.dropColumn("npmplus_revoked_sessions");
	});

	logger.info(`[${migrateName}] user Table altered`);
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
