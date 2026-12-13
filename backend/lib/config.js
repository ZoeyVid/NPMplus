import crypto from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { global as logger } from "../logger.js";
import sqliteEngine from "./knex-node-sqlite.js";

let instance = null;

const configure = () => {
	const envMysqlHost = process.env.DB_MYSQL_HOST || null;
	const envMysqlUser = process.env.DB_MYSQL_USER || null;
	const envMysqlName = process.env.DB_MYSQL_NAME || null;
	const envMysqlSSL = process.env.DB_MYSQL_SSL === "true";
	const envMysqlSSLRejectUnauthorized = process.env.DB_MYSQL_SSL_REJECT_UNAUTHORIZED !== "false";
	const envMysqlSSLVerifyIdentity = process.env.DB_MYSQL_SSL_VERIFY_IDENTITY !== "false";
	if (envMysqlHost && envMysqlUser && envMysqlName) {
		// we have enough mysql creds to go with mysql
		logger.info("Using MySQL configuration");
		logger.warn(
			"MariaDB/MySQL is unsupported, has no advantage over SQLite and is not recommended, note that you can't migrate to SQLite without a fresh install",
		);
		return {
			database: {
				engine: "mysql2",
				host: envMysqlHost,
				port: process.env.DB_MYSQL_PORT || 3306,
				user: envMysqlUser,
				password: process.env.DB_MYSQL_PASSWORD,
				name: envMysqlName,
				ssl: envMysqlSSL
					? { rejectUnauthorized: envMysqlSSLRejectUnauthorized, verifyIdentity: envMysqlSSLVerifyIdentity }
					: false,
			},
			keys: getKeys(),
		};
	}

	const envPostgresHost = process.env.DB_POSTGRES_HOST || null;
	const envPostgresUser = process.env.DB_POSTGRES_USER || null;
	const envPostgresName = process.env.DB_POSTGRES_NAME || null;
	if (envPostgresHost && envPostgresUser && envPostgresName) {
		// we have enough postgres creds to go with postgres
		logger.info("Using Postgres configuration");
		logger.warn(
			"PostgreSQL is unsupported, has no advantage over SQLite and is not recommended, note that you can't migrate to SQLite without a fresh install",
		);
		return {
			database: {
				engine: "pg",
				host: envPostgresHost,
				port: process.env.DB_POSTGRES_PORT || 5432,
				user: envPostgresUser,
				password: process.env.DB_POSTGRES_PASSWORD,
				name: envPostgresName,
			},
			keys: getKeys(),
		};
	}

	logger.info("Using Sqlite: /data/npmplus/database.sqlite");
	return {
		database: {
			engine: "knex-native",
			knex: {
				client: sqliteEngine,
				connection: {
					filename: "/data/npmplus/database.sqlite",
					options: { timeout: 1000 },
				},
				useNullAsDefault: true,
				pool: {
					afterCreate: (conn, done) => {
						conn.exec("PRAGMA synchronous = NORMAL");
						conn.exec("PRAGMA temp_store = MEMORY");
						conn.exec("PRAGMA secure_delete = FAST");
						conn.exec("PRAGMA optimize = 0x10002");
						done(null, conn);
					},
				},
			},
		},
		keys: getKeys(),
	};
};

const getKeys = () => {
	// Get keys from file
	logger.info("Checking for keys file: /data/npmplus/keys-hs512.json");
	if (!existsSync("/data/npmplus/keys-hs512.json")) {
		generateKeys();
	} else {
		logger.info("Keys file exists OK");
	}
	try {
		// Load this json keysFile synchronously and return the json object
		const rawData = readFileSync("/data/npmplus/keys-hs512.json", "utf8");
		return JSON.parse(rawData);
	} catch (err) {
		logger.error("Could not read JWT key from config file: /data/npmplus/keys-hs512.json", err);
		process.exit(1);
	}
};

const generateKeys = () => {
	logger.info("Creating a new JWT key...");

	// Write keys config
	try {
		writeFileSync(
			"/data/npmplus/keys-hs512.json",
			JSON.stringify({ key: crypto.randomBytes(64).toString("base64url") }, null, 2),
			{ mode: 0o600 },
		);
	} catch (err) {
		logger.error(`Could not write JWT key to config file: /data/npmplus/keys-hs512.json: ${err.message}`);
		process.exit(1);
	}
	logger.info("Wrote JWT key to config file: /data/npmplus/keys-hs512.json");
};

/**
 * Gets a specific key from the top level
 *
 * @param {string} key
 * @returns {*}
 */
const configGet = (key) => {
	instance ??= configure();
	if (key && instance[key] !== undefined) return instance[key];
	return instance;
};

/**
 * Is this a sqlite configuration?
 *
 * @returns {boolean}
 */
const isSqlite = () => {
	instance ??= configure();
	return instance.database.knex?.client === sqliteEngine;
};

/**
 * Is this a mysql configuration?
 *
 * @returns {boolean}
 */
const isMysql = () => {
	instance ??= configure();
	return instance.database.engine === "mysql2";
};

/**
 * Is this a postgres configuration?
 *
 * @returns {boolean}
 */
const isPostgres = () => {
	instance ??= configure();
	return instance.database.engine === "pg";
};

/**
 * Returns a secret key
 *
 * @returns {string}
 */
const getSecretKey = () => {
	instance ??= configure();
	return instance.keys.key;
};

export { configGet, getSecretKey, isMysql, isPostgres, isSqlite };
