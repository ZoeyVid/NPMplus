import { migrate as logger } from "../logger.js";

const migrateName = "nullable_placeholders";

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

	for (const tableName of ["proxy_host", "redirection_host", "dead_host", "stream"]) {
		await knex.schema.alterTable(tableName, (table) => {
			table.integer("certificate_id").unsigned().nullable().alter();
			table.integer("npmplus_mtls_certificate_id").unsigned().nullable().alter();
			if (tableName === "proxy_host") table.integer("forward_port").unsigned().nullable().alter();
		});
		await knex(tableName).where("certificate_id", 0).update({ certificate_id: null });
		await knex(tableName).where("npmplus_mtls_certificate_id", 0).update({ npmplus_mtls_certificate_id: null });
		logger.info(`[${migrateName}] ${tableName} Table altered`);
	}

	await knex("proxy_host").where("forward_port", 0).update({ forward_port: null });

	await knex.schema.alterTable("npmplus_location", (table) => {
		table.integer("forward_port").unsigned().nullable().alter();
	});
	await knex("npmplus_location").where("forward_port", 0).update({ forward_port: null });
	logger.info(`[${migrateName}] npmplus_location Table altered`);

	await knex.schema.alterTable("certificate", (table) => {
		table.integer("npmplus_propagation_seconds").unsigned().nullable().alter();
	});
	await knex("certificate").where("npmplus_propagation_seconds", 0).update({ npmplus_propagation_seconds: null });
	logger.info(`[${migrateName}] certificate Table altered`);

	await knex.schema.alterTable("setting", (table) => {
		table.integer("npmplus_status").unsigned().nullable().alter();
	});
	await knex("setting").where("npmplus_status", 0).update({ npmplus_status: null });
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
