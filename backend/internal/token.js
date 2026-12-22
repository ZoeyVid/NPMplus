import { decodeJwt } from "jose";
import Access from "../lib/access.js";
import { hash } from "../lib/argon2.js";
import errs from "../lib/error.js";
import authModel from "../models/auth.js";
import sessionModel from "../models/session.js";
import TokenModel from "../models/token.js";
import userModel from "../models/user.js";
import internalAuditLog from "./audit-log.js";
import mfa from "./mfa.js";
import totp from "./totp.js";

const consumedChallenges = new Map();
const startTime = Math.floor(Date.now() / 1000);

export default {
	/**
	 * @param   {Object} data
	 * @param   {String} data.identity
	 * @param   {String} data.secret
	 * @param   {Object} client
	 * @returns {Promise}
	 */
	getTokenFromEmail: async (data, client) => {
		const Token = TokenModel();

		const user = await userModel
			.query()
			.where("email", data.identity.toLowerCase())
			.andWhere("is_disabled", 0)
			.first();

		if (!user) {
			await hash(data.secret);
			throw new errs.PermissionError("Invalid email or password", "error.invalid-auth");
		}

		const auth = await authModel.query().where("user_id", user.id).andWhere("type", "password").first();

		if (!auth) {
			await hash(data.secret);
			throw new errs.PermissionError("Invalid email or password", "error.invalid-auth");
		}

		const valid = await auth.verifyPassword(data.secret);
		if (!valid) {
			throw new errs.PermissionError("Invalid email or password", "error.invalid-auth");
		}

		if (data.expires_in > process.env.TOKEN_MAX_EXPIRY) {
			throw new errs.ValidationError(`expires_in can not be greater than ${process.env.TOKEN_MAX_EXPIRY}`);
		}

		// Check if MFA is enabled
		const hasMfa = await mfa.isAnyEnabled(user.id);
		if (hasMfa) {
			if (data.code) {
				const validCode = await mfa.verifyForLogin(user.id, data.code);
				if (!validCode) {
					throw new errs.PermissionError("Invalid verification code", "error.invalid-code");
				}
			} else {
				// Return challenge token instead of full token
				const challengeToken = await Token.create({
					uid: user.id,
					scope: "mfa-challenge",
					method: "password",
					expiresIn: 180,
				});

				return {
					requiresTotp: await totp.isEnabled(user.id),
					token: challengeToken.token,
					expires: challengeToken.expires,
				};
			}
		}

		const signed = await Token.create({
			uid: user.id,
			scope: "user",
			expiresIn: (data.expires_in ?? 1) * 3600,
		});
		const { jti } = decodeJwt(signed.token);
		await sessionModel.query().insert({
			id: jti,
			jti,
			user_id: user.id,
			method: "password",
			...client,
			expires_on: signed.expires.slice(0, 19).replace("T", " "),
		});

		if (data.expires_in) {
			await internalAuditLog.add(new Access(null, client), {
				user_id: user.id,
				action: "updated",
				object_type: "user",
				meta: {
					name: user.name,
					token_created: {
						...decodeJwt(signed.token),
						expires: signed.expires,
						expires_in: `${data.expires_in}h`,
					},
				},
			});
		}

		return {
			token: signed.token,
			expires: signed.expires,
		};
	},

	/**
	 * @param   {Object} data
	 * @param   {String} data.identity
	 * @param   {Object} client
	 * @returns {Promise}
	 */
	getTokenFromOAuthClaim: async (data, client) => {
		const Token = TokenModel();

		const user = await userModel.query().where("email", data.identity).andWhere("is_disabled", 0).first();

		if (!user) {
			throw new errs.PermissionError("Invalid email or password");
		}

		// Check if MFA is enabled
		const hasMfa = await mfa.isAnyEnabled(user.id);
		if (hasMfa && process.env.OIDC_SKIP_MFA !== "true") {
			// Return challenge token instead of full token
			const challengeToken = await Token.create({
				uid: user.id,
				scope: "mfa-challenge",
				method: "oidc",
				expiresIn: 180,
			});

			return {
				requiresTotp: await totp.isEnabled(user.id),
				token: challengeToken.token,
				expires: challengeToken.expires,
			};
		}

		const signed = await Token.create({
			uid: user.id,
			scope: "user",
			expiresIn: 3600,
		});
		const { jti } = decodeJwt(signed.token);
		await sessionModel.query().insert({
			id: jti,
			jti,
			user_id: user.id,
			method: "oidc",
			...client,
			expires_on: signed.expires.slice(0, 19).replace("T", " "),
		});

		return {
			token: signed.token,
			expires: signed.expires,
		};
	},

	/**
	 * @param {Access} access
	 * @returns {Promise}
	 */
	getFreshToken: async (access) => {
		const Token = TokenModel();
		const userId = access?.token.getUserId(0);

		if (userId && access.token.hasScope("user")) {
			if (access.token.hasCustomExpiry()) {
				throw new errs.PermissionError("Tokens with a custom expiry can not be renewed");
			}

			const signed = await Token.create({
				uid: userId,
				sid: access.token.getSessionId(),
				scope: "user",
				expiresIn: 3600,
			});
			if (
				!(await sessionModel
					.query()
					.findById(access.token.getSessionId())
					.where("jti", access.token.getJti())
					.patch({
						...access.client,
						jti: decodeJwt(signed.token).jti,
						prev_jti: access.token.getJti(),
						expires_on: signed.expires.slice(0, 19).replace("T", " "),
					}))
			) {
				throw new errs.PermissionError("Token has been revoked");
			}

			return {
				token: signed.token,
				expires: signed.expires,
			};
		}
		throw new errs.AssertionFailedError("Existing token contained invalid user data");
	},

	/**
	 * @param {Access} access
	 * @returns {Promise}
	 */
	revoke: async (access) => {
		await sessionModel.query().deleteById(access.token.getSessionId());
	},

	/**
	 * Verify TOTP code and return full token
	 * @param {string} challengeToken
	 * @param {string} code
	 * @param {Object} client
	 * @returns {Promise}
	 */
	verifyTotp: async (challengeToken, code, client) => {
		const Token = TokenModel();

		// Verify challenge token
		let tokenData;
		try {
			tokenData = await Token.load(challengeToken);
		} catch (err) {
			throw new errs.AuthError("Invalid or expired challenge token", "error.invalid-challenge", {
				cause: err,
			});
		}

		// Check scope
		if (tokenData.scope !== "mfa-challenge") {
			throw new errs.AuthError("Invalid or expired challenge token", "error.invalid-challenge");
		}

		const userId = tokenData.uid;
		if (!userId) {
			throw new errs.AuthError("Invalid or expired challenge token", "error.invalid-challenge");
		}

		const user = await userModel.query().where("id", userId).andWhere("is_disabled", 0).first();
		if (!user || tokenData.iat <= user.npmplus_token_valid_after || tokenData.iat <= startTime) {
			throw new errs.AuthError("Invalid or expired challenge token", "error.invalid-challenge");
		}

		const now = Math.floor(Date.now() / 1000);
		for (const [jti, expires] of consumedChallenges) if (expires <= now) consumedChallenges.delete(jti);

		// Claim the challenge token before the code is checked, so no parallel or repeated request can consume a code
		if (consumedChallenges.has(tokenData.jti)) {
			throw new errs.AuthError("Invalid or expired challenge token", "error.invalid-challenge");
		}
		consumedChallenges.set(tokenData.jti, tokenData.exp);

		// Verify TOTP code
		if (!(await mfa.verifyForLogin(userId, code))) {
			consumedChallenges.delete(tokenData.jti);
			throw new errs.PermissionError("Invalid verification code", "error.invalid-code");
		}

		const signed = await Token.create({
			uid: userId,
			scope: "user",
			expiresIn: 3600,
		});
		const { jti } = decodeJwt(signed.token);
		await sessionModel.query().insert({
			id: jti,
			jti,
			user_id: userId,
			method: tokenData.method,
			...client,
			expires_on: signed.expires.slice(0, 19).replace("T", " "),
		});

		return {
			token: signed.token,
			expires: signed.expires,
		};
	},
};
