import { migrate as logger } from "../logger.js";

const migrateName = "upstreams";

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

	for (const type of ["proxy", "stream"]) {
		await knex.schema.createTable(`npmplus_${type}_upstream`, (table) => {
			table.increments().primary();
			table.dateTime("created_on").notNull();
			table.dateTime("modified_on").notNull();
			table.integer("owner_user_id").notNull().unsigned();
			table.string("name").notNull();
			table.string("method").notNull().defaultTo("round_robin");
			table.string("hash_key").notNull().defaultTo("");
			table.integer("hash_consistent").notNull().unsigned().defaultTo(0);
			table
				.string("least_time_mode")
				.notNull()
				.defaultTo(type === "proxy" ? "header" : "connect");
			table.integer("least_time_inflight").notNull().unsigned().defaultTo(0);
			table.integer("random_two").notNull().unsigned().defaultTo(0);
			if (type === "proxy") {
				table.integer("sticky_cookie").notNull().unsigned().defaultTo(0);
				table.string("sticky_cookie_name").notNull().defaultTo("");
				table.string("sticky_expires").notNull().defaultTo("");
				table.string("sticky_domain").notNull().defaultTo("");
				table.string("sticky_path").notNull().defaultTo("");
				table.integer("sticky_httponly").notNull().unsigned().defaultTo(0);
				table.integer("sticky_secure").notNull().unsigned().defaultTo(0);
				table.string("sticky_samesite").notNull().defaultTo("");
			}
			table.integer("nginx_online").notNull().unsigned().defaultTo(0);
			table.text("nginx_err").notNull();
			table.string("npmplus_directory").notNull().defaultTo("");
		});

		await knex.schema.createTable(`npmplus_${type}_upstream_server`, (table) => {
			table.increments().primary();
			table.integer("upstream_id").notNull().unsigned().index();
			table.integer("position").notNull().unsigned();
			table.string("host").notNull();
			table.integer("port").unsigned();
			table.string("service").notNull().defaultTo("");
			table.integer("weight").unsigned();
			table.integer("max_fails").unsigned();
			table.integer("fail_timeout").unsigned();
			table.integer("backup").notNull().unsigned().defaultTo(0);
			table.integer("down").notNull().unsigned().defaultTo(0);
			if (type === "proxy") table.integer("drain").notNull().unsigned().defaultTo(0);
		});

		logger.info(`[${migrateName}] npmplus_${type}_upstream Tables created`);
	}

	await knex.schema.alterTable("user_permission", (table) => {
		table.string("npmplus_proxy_upstreams").notNull().defaultTo("hidden");
		table.string("npmplus_stream_upstreams").notNull().defaultTo("hidden");
	});
	await knex("user_permission").whereNot("proxy_hosts", "hidden").update({ npmplus_proxy_upstreams: "view" });
	await knex("user_permission").whereNot("streams", "hidden").update({ npmplus_stream_upstreams: "view" });
	await knex.schema.alterTable("user_permission", (table) => {
		table.string("npmplus_proxy_upstreams").notNull().alter();
		table.string("npmplus_stream_upstreams").notNull().alter();
	});

	logger.info(`[${migrateName}] user_permission Table altered`);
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
