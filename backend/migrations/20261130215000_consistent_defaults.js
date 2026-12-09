import { migrate as logger } from "../logger.js";

const migrateName = "consistent_defaults";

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

	for (const tableName of ["proxy_host", "redirection_host", "dead_host"]) {
		await knex.schema.alterTable(tableName, (table) => {
			table.json("meta").notNull().defaultTo({}).alter();
			table.text("advanced_config").notNull().alter();
			table.text("npmplus_nginx_err").notNull().alter();
			if (tableName === "proxy_host") table.text("npmplus_location_config").notNull().alter();
		});
		logger.info(`[${migrateName}] ${tableName} Table altered`);
	}

	await knex.schema.alterTable("stream", (table) => {
		table.json("meta").notNull().defaultTo({}).alter();
		table.text("npmplus_advanced_config").notNull().alter();
		table.text("npmplus_nginx_err").notNull().alter();
	});
	logger.info(`[${migrateName}] stream Table altered`);

	await knex.schema.alterTable("npmplus_location", (table) => {
		table.text("npmplus_location_config").notNull().alter();
	});
	logger.info(`[${migrateName}] npmplus_location Table altered`);

	await knex.schema.alterTable("certificate", (table) => {
		table.string("nice_name").notNull().alter();
		table.json("domain_names").notNull().defaultTo([]).alter();
		table.json("meta").notNull().defaultTo({}).alter();
		table.text("npmplus_dns_provider_credentials").notNull().alter();
	});
	logger.info(`[${migrateName}] certificate Table altered`);

	for (const tableName of ["access_list", "access_list_auth", "access_list_client", "auth"]) {
		await knex.schema.alterTable(tableName, (table) => {
			table.json("meta").notNull().defaultTo({}).alter();
		});
		logger.info(`[${migrateName}] ${tableName} Table altered`);
	}

	await knex.schema.alterTable("setting", (table) => {
		table.string("name", 100).notNull().defaultTo("").alter();
		table.string("description", 255).notNull().defaultTo("").alter();
		table.json("meta").notNull().defaultTo({}).alter();
		table.text("npmplus_html", "longtext").notNull().alter();
	});
	logger.info(`[${migrateName}] setting Table altered`);

	await knex.schema.alterTable("user", (table) => {
		table.string("avatar").notNull().defaultTo("").alter();
	});
	logger.info(`[${migrateName}] user Table altered`);

	await knex.schema.alterTable("audit_log", (table) => {
		table.string("object_type").notNull().alter();
	});
	logger.info(`[${migrateName}] audit_log Table altered`);

	await knex.schema.alterTable("npmplus_proxy_host_access_list", (table) => {
		table.integer("location_id").notNull().unsigned().alter({ alterNullable: false });
		table.integer("position").notNull().unsigned().alter();
	});
	logger.info(`[${migrateName}] npmplus_proxy_host_access_list Table altered`);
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
