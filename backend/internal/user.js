import crypto from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import { hash } from "../lib/argon2.js";
import errs from "../lib/error.js";
import { gravatar as logger } from "../logger.js";
import authModel from "../models/auth.js";
import now from "../models/now_helper.js";
import sessionModel from "../models/session.js";
import userModel from "../models/user.js";
import userPermissionModel from "../models/user_permission.js";
import pjson from "../package.json" with { type: "json" };
import internalAuditLog from "./audit-log.js";

const avatarExts = ["png", "jpg", "gif", "webp"];

const avatarExt = (b) => {
	if (!b || b.length < 12) return null;
	if (b.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return "png";
	if (b.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))) return "jpg";
	if (b.subarray(0, 4).toString("latin1") === "GIF8") return "gif";
	if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") {
		return "webp";
	}
	return null;
};

const internalUser = {
	/**
	 * Create a user can happen unauthenticated only once and only when no active users exist.
	 * Otherwise, a valid auth method is required.
	 *
	 * @param   {Access}  access
	 * @param   {Object}  data
	 * @returns {Promise}
	 */
	create: async (access, data) => {
		const auth = data.auth || null;
		delete data.auth;

		data.email = data.email.toLowerCase();

		access.canAdmin();

		if (!(await internalUser.isEmailAvailable(data.email))) {
			throw new errs.ValidationError(`Email address already in use - ${data.email}`);
		}

		if (auth) auth.secret = await hash(auth.secret);

		let user = await userModel.transaction(async (trx) => {
			const insertedUser = await userModel.query(trx).insertAndFetch(data);
			if (auth) {
				await authModel.query(trx).insert({
					user_id: insertedUser.id,
					type: auth.type,
					secret: auth.secret,
				});
			}

			// Create permissions row as well
			await userPermissionModel.query(trx).insert({
				user_id: insertedUser.id,
				visibility: data.npmplus_is_admin ? "all" : "user",
				proxy_hosts: "hidden",
				redirection_hosts: "hidden",
				dead_hosts: "hidden",
				streams: "hidden",
				access_lists: "hidden",
				certificates: "hidden",
				npmplus_proxy_upstreams: "hidden",
				npmplus_stream_upstreams: "hidden",
			});

			return insertedUser;
		});

		await userModel
			.query()
			.findById(user.id)
			.patch({ avatar: await internalUser.fetchGravatar(user.id, user.email, user.name) });

		user = await internalUser.get(access, { id: user.id });

		await internalAuditLog.add(access, {
			action: "created",
			object_type: "user",
			meta: user,
		});

		return user;
	},

	fetchGravatar: async (id, email, name) => {
		for (const e of avatarExts) await rm(`/data/npmplus/gravatar/${id}.${e}`, { force: true });
		if (process.env.DISABLE_GRAVATAR === "true") return "/images/default-avatar.svg";
		try {
			const response = await fetch(
				`https://www.gravatar.com/avatar/${crypto.hash("sha256", email)}?s=64&default=initials&name=${encodeURIComponent(
					name
						.split(" ")
						.map((n) => n[0])
						.join(""),
				)}`,
				{
					headers: {
						"User-Agent": `NPMplus/${pjson.version}`,
					},
					signal: AbortSignal.timeout(10000),
				},
			);

			if (!response.ok) throw new Error(`Status code: ${response.status}`);

			const buffer = Buffer.from(await response.arrayBuffer());
			const ext = avatarExt(buffer);
			if (!ext) throw new Error("Unsupported image format");

			await writeFile(`/data/npmplus/gravatar/${id}.${ext}`, buffer);

			return `/images/gravatar/${id}.${ext}?v=${Date.now()}`;
		} catch (err) {
			logger.error(`Error downloading gravatar: ${err.message}`);
			return "/images/default-avatar.svg";
		}
	},

	deleteAvatarFiles: async (id) => {
		for (const e of avatarExts) {
			await rm(`/data/npmplus/avatar/${id}.${e}`, { force: true });
			await rm(`/data/npmplus/gravatar/${id}.${e}`, { force: true });
		}
	},

	setAvatar: async (access, id, file) => {
		access.canUser(id);
		const ext = avatarExt(file?.buffer);
		if (!ext) throw new errs.ValidationError("Invalid avatar file type");
		const user = await internalUser.get(access, { id });
		await internalUser.deleteAvatarFiles(user.id);
		await writeFile(`/data/npmplus/avatar/${user.id}.${ext}`, file.buffer);
		await userModel
			.query()
			.findById(user.id)
			.patch({ avatar: `/images/avatar/${user.id}.${ext}?v=${Date.now()}` });
		const savedUser = await internalUser.get(access, { id: user.id });

		await internalAuditLog.add(access, {
			action: "updated",
			object_type: "user",
			meta: { ...savedUser, avatar_changed: true },
		});

		return savedUser;
	},

	deleteAvatar: async (access, id) => {
		access.canUser(id);
		const user = await internalUser.get(access, { id });
		for (const e of avatarExts) await rm(`/data/npmplus/avatar/${user.id}.${e}`, { force: true });
		await userModel.query().findById(user.id).patch({ avatar: "" });
		return internalUser.update(access, { id: user.id });
	},

	/**
	 * @param  {Access}  access
	 * @param  {Object}  data
	 * @param  {Integer} data.id
	 * @param  {String}  [data.email]
	 * @param  {String}  [data.name]
	 * @return {Promise}
	 */
	update: async (access, data) => {
		access.canUser(data.id);
		if (data.npmplus_is_admin !== undefined) access.canAdmin();
		if (
			data.id === access.token.getUserId(0) &&
			(data.npmplus_is_admin !== undefined || data.is_disabled !== undefined)
		) {
			throw new errs.PermissionError("You cannot change your own roles or disable yourself.");
		}
		const existingUser = await internalUser.get(access, { id: data.id });
		// 2. if email is to be changed, find other users with that email
		if (data.email !== undefined) {
			data.email = data.email.toLowerCase();

			if (existingUser.email !== data.email && !(await internalUser.isEmailAvailable(data.email, data.id))) {
				throw new errs.ValidationError(`Email address already in use - ${data.email}`);
			}
		}

		if (existingUser.avatar?.startsWith("/images/avatar/")) {
			data.avatar = existingUser.avatar;
		} else {
			data.avatar = await internalUser.fetchGravatar(
				existingUser.id,
				data.email || existingUser.email,
				data.name || existingUser.name,
			);
		}

		if (data.is_disabled) data.npmplus_token_valid_after = Math.floor(Date.now() / 1000);

		await userModel.query().findById(existingUser.id).patch(data);
		if (data.is_disabled) await sessionModel.query().where("user_id", existingUser.id).delete();
		const user = await internalUser.get(access, { id: data.id });

		await internalAuditLog.add(access, {
			action: "updated",
			object_type: "user",
			meta: user,
		});

		return user;
	},

	/**
	 * @param  {Access}   access
	 * @param  {Object}   [data]
	 * @param  {Integer}  [data.id]          Defaults to the token user
	 * @param  {Array}    [data.expand]
	 * @return {Promise}
	 */
	get: async (access, data) => {
		data.id ||= access.token.getUserId(0);

		access.canUser(data.id);

		const query = userModel.query().where("id", data.id).allowGraph("[permissions]").first();

		if (data.expand) query.withGraphFetched(`[${data.expand.join(", ")}]`);

		const row = await query;
		if (!row?.id) {
			throw new errs.ItemNotFoundError(data.id);
		}

		if (row.id === access.token.getUserId(0)) {
			row.goaccess = process.env.GOA === "true" && row.npmplus_is_admin;
			row.http3_without_bpf = process.env.DISABLE_H3_QUIC === "false" && process.env.NGINX_QUIC_BPF === "false";
		}
		return row;
	},

	/**
	 * Checks if an email address is available, but if a user_id is supplied, it will ignore checking
	 * against that user.
	 *
	 * @param email
	 * @param user_id
	 */
	isEmailAvailable: async (email, user_id) => {
		const query = userModel.query().where("email", "=", email).first();

		if (user_id !== undefined) query.where("id", "!=", user_id);

		const user = await query;

		return !user;
	},

	/**
	 * @param {Access}  access
	 * @param {Object}  data
	 * @param {Integer} data.id
	 * @param {String}  [data.reason]
	 * @returns {Promise}
	 */
	delete: async (access, data) => {
		access.canAdmin();

		const user = await internalUser.get(access, { id: data.id });

		// Make sure user can't delete themselves
		if (user.id === access.token.getUserId(0)) {
			throw new errs.PermissionError("You cannot delete yourself.");
		}

		await userModel.transaction(async (trx) => {
			await authModel.query(trx).where("user_id", user.id).delete();
			await userPermissionModel.query(trx).where("user_id", user.id).delete();
			await sessionModel.query(trx).where("user_id", user.id).delete();
			await userModel.query(trx).deleteById(user.id);
		});
		await internalUser.deleteAvatarFiles(user.id);

		await internalAuditLog.add(access, {
			action: "deleted",
			object_type: "user",
			meta: user,
		});

		return user;
	},

	/**
	 * All users
	 *
	 * @param   {Access}  access
	 * @returns {Promise}
	 */
	getAll: async (access) => {
		access.canAdmin();
		const users = await userModel.query().groupBy("id").orderBy("name", "ASC");
		const mfaUserIds = new Set((await authModel.query().where("type", "totp")).map(({ user_id }) => user_id));
		for (const user of users) user.mfa_enabled = mfaUserIds.has(user.id);
		return users;
	},

	/**
	 * @param  {Access}  access
	 * @param  {Object}  data
	 * @param  {Integer} data.id
	 * @param  {String}  data.type
	 * @param  {String}  data.secret
	 * @param  {Boolean} [data.keep_sessions]
	 * @return {Promise}
	 */
	setPassword: async (access, data) => {
		access.canUser(data.id);

		const user = await internalUser.get(access, { id: data.id });

		if (user.id === access.token.getUserId(0)) {
			// they're setting their own password. Make sure their current password is correct
			if (!data.current) throw new errs.ValidationError("Current password was not supplied");

			const auth = await authModel.query().where("user_id", user.id).andWhere("type", "password").first();
			if (!(await auth?.verifyPassword(data.current))) {
				throw new errs.PermissionError("Invalid email or password", "error.invalid-auth");
			}
		}

		const secret = await hash(data.secret);

		await userModel.transaction(async (trx) => {
			const existing_auth = await authModel
				.query(trx)
				.where("user_id", user.id)
				.andWhere("type", data.type)
				.first();

			if (existing_auth) {
				await authModel.query(trx).where("user_id", user.id).andWhere("type", data.type).patch({ secret });
			} else {
				await authModel.query(trx).insert({
					user_id: user.id,
					type: data.type,
					secret,
				});
			}

			await userModel
				.query(trx)
				.where("id", user.id)
				.patch({ npmplus_token_valid_after: Math.floor(Date.now() / 1000) });
			if (!data.keep_sessions) {
				await sessionModel
					.query(trx)
					.where("user_id", user.id)
					.andWhereNot("id", access.token.getSessionId())
					.delete();
			}
		});

		await internalAuditLog.add(access, {
			action: "updated",
			object_type: "user",
			meta: {
				name: user.name,
				password_changed: true,
				auth_type: data.type,
				sessions_revoked: !data.keep_sessions,
			},
		});

		return true;
	},

	/**
	 * @param  {Access}  access
	 * @param  {Object}  data
	 * @return {Promise}
	 */
	setPermissions: async (access, data) => {
		access.canAdmin();

		const user = await internalUser.get(access, { id: data.id });

		let permissions;

		const { id, ...permissionData } = data;
		const existing_auth = await userPermissionModel.query().where("user_id", user.id).first();

		const merged = {
			visibility: "user",
			proxy_hosts: "hidden",
			redirection_hosts: "hidden",
			dead_hosts: "hidden",
			streams: "hidden",
			access_lists: "hidden",
			certificates: "hidden",
			npmplus_proxy_upstreams: "hidden",
			npmplus_stream_upstreams: "hidden",
			...existing_auth,
			...permissionData,
		};
		if (merged.proxy_hosts !== "hidden" && merged.access_lists === "hidden") {
			throw new errs.ValidationError("Access lists can not be hidden while proxy hosts are visible");
		}
		if (merged.proxy_hosts !== "hidden" && merged.npmplus_proxy_upstreams === "hidden") {
			throw new errs.ValidationError("Proxy upstreams can not be hidden while proxy hosts are visible");
		}
		if (merged.streams !== "hidden" && merged.npmplus_stream_upstreams === "hidden") {
			throw new errs.ValidationError("Stream upstreams can not be hidden while streams are visible");
		}
		if (
			merged.certificates === "hidden" &&
			["proxy_hosts", "redirection_hosts", "dead_hosts", "streams"].some((type) => merged[type] !== "hidden")
		) {
			throw new errs.ValidationError("Certificates can not be hidden while hosts are visible");
		}

		if (existing_auth) {
			permissions = await userPermissionModel
				.query()
				.where("user_id", user.id)
				.patchAndFetchById(existing_auth.id, { user_id: user.id, ...permissionData });
		} else {
			permissions = await userPermissionModel.query().insertAndFetch({ user_id: user.id, ...merged });
		}

		await internalAuditLog.add(access, {
			action: "updated",
			object_type: "user",
			meta: {
				name: user.name,
				permissions,
			},
		});

		return true;
	},

	revokeSessions: async (access, userId) => {
		access.canUser(userId);
		const user = await userModel
			.query()
			.patchAndFetchById(userId, { npmplus_token_valid_after: Math.floor(Date.now() / 1000) });
		if (!user) throw new errs.ItemNotFoundError(userId);
		await sessionModel.query().where("user_id", userId).delete();

		await internalAuditLog.add(access, {
			action: "updated",
			object_type: "user",
			meta: {
				name: user.name,
				sessions_revoked: true,
			},
		});

		return true;
	},

	/**
	 * @param  {Access}  access
	 * @param  {Integer} userId
	 * @return {Promise}
	 */
	getSessions: async (access, userId) => {
		access.canUser(userId);
		const sessions = await sessionModel
			.query()
			.where("user_id", userId)
			.andWhere("expires_on", ">", now())
			.orderBy("modified_on", "DESC");
		for (const session of sessions) session.current = session.id === access.token.getSessionId();
		return sessions;
	},

	/**
	 * @param  {Access}  access
	 * @param  {Integer} userId
	 * @param  {String}  sessionId
	 * @return {Promise}
	 */
	deleteSession: async (access, userId, sessionId) => {
		access.canUser(userId);
		if (sessionId === access.token.getSessionId()) {
			throw new errs.ValidationError("The current session can only be ended by logging out");
		}

		const user = await internalUser.get(access, { id: userId });
		if (!(await sessionModel.query().deleteById(sessionId).where("user_id", user.id))) {
			throw new errs.ItemNotFoundError(sessionId);
		}

		await internalAuditLog.add(access, {
			action: "updated",
			object_type: "user",
			meta: {
				name: user.name,
				session_revoked: sessionId,
			},
		});

		return true;
	},
};

export default internalUser;
