import { readdir, readFile, writeFile } from "node:fs/promises";
import bcrypt from "bcryptjs";
import { migrate as logger } from "../logger.js";

const migrateName = "hash_access_list_passwords";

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

	const lines = new Map();
	for (const { id, username, password } of await knex("access_list_auth").select("id", "username", "password")) {
		if (!password || password.startsWith("$2")) continue;
		const hash = await bcrypt.hash(password, 5);
		await knex("access_list_auth").where("id", id).update({ password: hash });
		lines.set(`${username}:${password}`, `${username}:${hash}`);
	}

	logger.info(`[${migrateName}] hashed ${lines.size} plain text access list passwords`);
	if (lines.size === 0) return;

	for (const entry of await readdir("/data/access", { withFileTypes: true })) {
		if (!entry.isFile()) continue;
		const file = `/data/access/${entry.name}`;
		const content = await readFile(file, "utf8");
		const fixed = content
			.split("\n")
			.map((line) => lines.get(line) ?? line)
			.join("\n");
		if (fixed !== content) await writeFile(file, fixed, { encoding: "utf8" });
	}

	logger.info(`[${migrateName}] replaced plain text passwords in htpasswd files`);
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
