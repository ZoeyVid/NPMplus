import { migrate as logger } from "../logger.js";

const migrateName = "default_avatar_svg";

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

	await knex("user").where("avatar", "/images/default-avatar.jpg").update({ avatar: "/images/default-avatar.svg" });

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
