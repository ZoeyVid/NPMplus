import crypto from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { global as logger } from "../logger.js";

const testRoot = process.env.NODE_ENV === "test" ? process.env.NPMPLUS_TEST_ROOT : null;
if (process.env.NODE_ENV === "test" && (!testRoot || !isAbsolute(testRoot))) {
	throw new Error("Tests require an isolated NPMPLUS_TEST_ROOT before loading application configuration");
}
const keysFile = testRoot ? join(testRoot, "data/npmplus/keys-ec.json") : "/data/npmplus/keys-ec.json";
const sqliteEngine = "better-sqlite3";
const mysqlEngine = "mysql2";
const postgresEngine = "pg";
const truthyPattern = /^(?<value>1|true|yes|on)$/iu;

let instance = null;

const configure = () => {
	const toBool = (v) => truthyPattern.test((v || "").trim());

	const envMysqlHost = process.env.DB_MYSQL_HOST || null;
	const envMysqlUser = process.env.DB_MYSQL_USER || null;
	const envMysqlName = process.env.DB_MYSQL_NAME || null;
	const envMysqlSSL = toBool(process.env.DB_MYSQL_SSL);
	const envMysqlSSLRejectUnauthorized =
		process.env.DB_MYSQL_SSL_REJECT_UNAUTHORIZED === undefined
			? true
			: toBool(process.env.DB_MYSQL_SSL_REJECT_UNAUTHORIZED);
	const envMysqlSSLVerifyIdentity =
		process.env.DB_MYSQL_SSL_VERIFY_IDENTITY === undefined
			? true
			: toBool(process.env.DB_MYSQL_SSL_VERIFY_IDENTITY);
	if (envMysqlHost && envMysqlUser && envMysqlName) {
		// we have enough mysql creds to go with mysql
		logger.info("Using MySQL configuration");
		logger.warn(
			"MariaDB/MySQL is unsupported, has no advantage over SQLite and is not recommended, note that you can't migrate to SQLite without a fresh install",
		);
		return {
			database: {
				engine: mysqlEngine,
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
				engine: postgresEngine,
				host: envPostgresHost,
				port: process.env.DB_POSTGRES_PORT || 5432,
				user: envPostgresUser,
				password: process.env.DB_POSTGRES_PASSWORD,
				name: envPostgresName,
			},
			keys: getKeys(),
		};
	}

	const envSqliteFile = testRoot ? join(testRoot, "data/npmplus/database.sqlite") : "/data/npmplus/database.sqlite";

	logger.info(`Using Sqlite: ${envSqliteFile}`);
	return {
		database: {
			engine: "knex-native",
			knex: {
				client: sqliteEngine,
				connection: {
					filename: envSqliteFile,
				},
				useNullAsDefault: true,
				pool: {
					afterCreate: (conn, done) => {
						// wait out transient write contention (telemetry/audit
						// writers vs API reads) instead of failing with SQLITE_BUSY
						conn.pragma("busy_timeout = 5000");
						// keep the page cache in RAM; the admin database is small
						// enough that most reads never touch disk after this
						conn.pragma("cache_size = -20000");
						conn.pragma("synchronous = NORMAL");
						conn.pragma("temp_store = MEMORY");
						conn.pragma("optimize = 0x10002");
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
	logger.info("Checking for keys file:", keysFile);
	if (!existsSync(keysFile)) {
		generateKeys();
	} else {
		logger.info("Keys file exists OK");
	}
	try {
		// Load this json keysFile synchronously and return the json object
		const rawData = readFileSync(keysFile, "utf8");
		return JSON.parse(rawData);
	} catch (err) {
		logger.error(`Could not read JWT key from config file: ${keysFile}`, err);
		process.exit(1);
	}
};

const generateKeys = () => {
	logger.info("Creating a new JWT key pair...");

	// Now create the keys and save them in the config.
	const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", {
		namedCurve: "P-521",
		publicKeyEncoding: {
			type: "spki",
			format: "pem",
		},
		privateKeyEncoding: {
			type: "pkcs8",
			format: "pem",
		},
	});

	// Write keys config
	try {
		writeFileSync(keysFile, JSON.stringify({ key: privateKey, pub: publicKey }, null, 2), { mode: 0o600 });
	} catch (err) {
		logger.error(`Could not write JWT key to config file: ${keysFile}: ${err.message}`);
		process.exit(1);
	}
	logger.info(`Wrote JWT key to config file: ${keysFile}`);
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
	return instance.database.engine === mysqlEngine;
};

/**
 * Is this a postgres configuration?
 *
 * @returns {boolean}
 */
const isPostgres = () => {
	instance ??= configure();
	return instance.database.engine === postgresEngine;
};

/**
 * Returns a public key
 *
 * @returns {string}
 */
const getPublicKey = () => {
	instance ??= configure();
	return instance.keys.pub;
};

/**
 * Returns a private key
 *
 * @returns {string}
 */
const getPrivateKey = () => {
	instance ??= configure();
	return instance.keys.key;
};

export { configGet, getPrivateKey, getPublicKey, isMysql, isPostgres, isSqlite };
