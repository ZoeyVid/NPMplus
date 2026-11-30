import { migrate as logger } from "../logger.js";

const migrateName = "setting_meta_to_columns";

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

	await knex.schema.alterTable("setting", (table) => {
		table.string("npmplus_redirect", 255).notNull().defaultTo("");
		table.text("npmplus_html", "longtext").notNull().defaultTo("");
		table.integer("npmplus_status").notNull().unsigned().defaultTo(0);
	});

	for (const row of await knex("setting").select("id", "meta")) {
		const meta = (typeof row.meta === "string" ? JSON.parse(row.meta) : row.meta) ?? {};
		await knex("setting")
			.where("id", row.id)
			.update({
				npmplus_redirect: typeof meta.redirect === "string" ? meta.redirect.slice(0, 255) : "",
				npmplus_html: typeof meta.html === "string" ? meta.html : "",
				npmplus_status:
					Number.isInteger(meta.status) && meta.status >= 400 && meta.status <= 599 ? meta.status : 0,
				meta: "{}",
			});
	}

	logger.info(`[${migrateName}] setting Table altered`);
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
