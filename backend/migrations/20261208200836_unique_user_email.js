import { migrate as logger } from "../logger.js";

const migrateName = "unique_user_email";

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

	const kept = new Set();
	for (const { id, email } of await knex("user").select("id", "email").orderBy(["is_disabled", "id"])) {
		if (kept.has(email)) {
			const replacement = `duplicate-${id}@invalid`;
			await knex("user").where("id", id).update({ email: replacement, is_disabled: true });
			logger.warn(
				`[${migrateName}] user #${id} shared the email ${email} with another user, changed it to ${replacement} and disabled the user`,
			);
		} else {
			kept.add(email);
		}
	}

	await knex.schema.alterTable("user", (table) => {
		table.unique(["email"]);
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
