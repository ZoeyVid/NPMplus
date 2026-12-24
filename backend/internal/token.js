import crypto from "node:crypto";
import { hash } from "../lib/argon2.js";
import errs from "../lib/error.js";
import { parseDatePeriod } from "../lib/helpers.js";
import { issuedAfter } from "../lib/token-time.js";
import authModel from "../models/auth.js";
import TokenModel from "../models/token.js";
import userModel from "../models/user.js";
import mfa from "./mfa.js";
import { assertTokenSession, consumeChallengeSession, issueSessionToken } from "./token-session.js";
import totp from "./totp.js";

const ERROR_MESSAGE_INVALID_AUTH = "Invalid email or password";
const ERROR_MESSAGE_INVALID_AUTH_I18N = "error.invalid-auth";
const ERROR_MESSAGE_INVALID_CODE = "Invalid verification code";
const ERROR_MESSAGE_INVALID_CODE_I18N = "error.invalid-code";

const issueUserToken = async (user, { skipMfa = false } = {}) => {
	const Token = TokenModel();
	const hasMfa = await mfa.isAnyEnabled(user.id);
	if (hasMfa && !skipMfa) {
		const challengeToken = await issueSessionToken(Token, {
			iss: "api",
			iat: await issuedAfter(user.npmplus_token_valid_after),
			attrs: { id: user.id },
			scope: ["mfa-challenge"],
			expiresIn: "3m",
		});

		return {
			requiresTotp: await totp.isEnabled(user.id),
			token: challengeToken.token,
			expires: parseDatePeriod("3m").toISOString(),
		};
	}

	const signed = await issueSessionToken(Token, {
		iss: "api",
		iat: await issuedAfter(user.npmplus_token_valid_after),
		attrs: { id: user.id },
		scope: ["user"],
		expiresIn: "1h",
	});

	return {
		token: signed.token,
		expires: parseDatePeriod("1h").toISOString(),
	};
};

export default {
	/**
	 * @param   {Object} data
	 * @param   {String} data.identity
	 * @param   {String} data.secret
	 * @returns {Promise}
	 */
	getTokenFromEmail: async (data) => {
		const Token = TokenModel();

		const user = await userModel
			.query()
			.where("email", data.identity.toLowerCase())
			.andWhere("is_deleted", 0)
			.andWhere("is_disabled", 0)
			.first();

		if (!user) {
			await hash(data.secret);
			throw new errs.PermissionError(ERROR_MESSAGE_INVALID_AUTH, ERROR_MESSAGE_INVALID_AUTH_I18N);
		}

		const auth = await authModel.getPasswordAuth(user.id);

		if (!auth) {
			await hash(data.secret);
			throw new errs.PermissionError(ERROR_MESSAGE_INVALID_AUTH, ERROR_MESSAGE_INVALID_AUTH_I18N);
		}

		const valid = await auth.verifyPassword(data.secret);
		if (!valid) {
			throw new errs.PermissionError(ERROR_MESSAGE_INVALID_AUTH, ERROR_MESSAGE_INVALID_AUTH_I18N);
		}

		// Check if MFA is enabled
		const hasMfa = await mfa.isAnyEnabled(user.id);
		if (hasMfa) {
			if (data.code) {
				const validCode = await mfa.verifyForLogin(user.id, data.code);
				if (!validCode) {
					throw new errs.PermissionError(ERROR_MESSAGE_INVALID_CODE, ERROR_MESSAGE_INVALID_CODE_I18N);
				}
			} else {
				// Return challenge token instead of full token
				const challengeToken = await issueSessionToken(Token, {
					iss: "api",
					iat: await issuedAfter(user.npmplus_token_valid_after),
					attrs: {
						id: user.id,
					},
					scope: ["mfa-challenge"],
					expiresIn: "3m",
				});

				return {
					requiresTotp: await totp.isEnabled(user.id),
					token: challengeToken.token,
					expires: parseDatePeriod("3m").toISOString(),
				};
			}
		}

		const signed = await issueSessionToken(Token, {
			iss: "api",
			iat: await issuedAfter(user.npmplus_token_valid_after),
			attrs: {
				id: user.id,
			},
			scope: ["user"],
			expiresIn: "1h",
		});

		return {
			token: signed.token,
			expires: parseDatePeriod("1h").toISOString(),
		};
	},

	/**
	 * @param   {Object} data
	 * @param   {String} data.identity
	 * @param   {String} data.issuer
	 * @param   {String} data.subject
	 * @param   {Boolean} data.emailVerified
	 * @returns {Promise}
	 */
	getTokenFromOAuthClaim: async (data) => {
		if (!data.issuer || !data.subject) {
			throw new errs.PermissionError("The Identity Provider didn't send a stable identity.");
		}

		const identityHash = crypto.createHash("sha256").update(`${data.issuer}\0${data.subject}`).digest("hex");
		let binding = await authModel.getOidcAuth(identityHash);
		let user;

		if (binding) {
			user = await userModel
				.query()
				.where("id", binding.user_id)
				.andWhere("is_deleted", 0)
				.andWhere("is_disabled", 0)
				.first();
		} else {
			// Email is used only for the first link, and only when the provider
			// explicitly attests that it is verified. Later logins use issuer+sub.
			if (data.emailVerified !== true) {
				throw new errs.PermissionError("A verified email is required to link this OIDC identity.");
			}
			user = await userModel
				.query()
				.where("email", data.identity.toLowerCase().trim())
				.andWhere("is_deleted", 0)
				.andWhere("is_disabled", 0)
				.first();

			if (user) {
				try {
					binding = await authModel.query().insert({
						user_id: user.id,
						type: "oidc",
						secret: identityHash,
						meta: { issuer: data.issuer, subject: data.subject },
					});
				} catch {
					binding = await authModel.getOidcAuth(identityHash);
					if (!binding || binding.user_id !== user.id) {
						throw new errs.PermissionError(ERROR_MESSAGE_INVALID_AUTH);
					}
				}
			}
		}

		if (!user) {
			throw new errs.PermissionError(ERROR_MESSAGE_INVALID_AUTH);
		}

		return issueUserToken(user, { skipMfa: process.env.OIDC_SKIP_MFA === "true" });
	},

	/**
	 * @param {Access} access
	 * @returns {Promise}
	 */
	getFreshToken: async (access, afterRevoke) => {
		const Token = TokenModel();

		if (access?.token.getUserId(0) && access.token.hasScope("user")) {
			const signed = await issueSessionToken(
				Token,
				{
					iss: "api",
					scope: ["user"],
					attrs: {
						id: access.token.getUserId(0),
					},
					expiresIn: "1h",
					iat: await issuedAfter(afterRevoke ? Math.floor(Date.now() / 1000) : 0),
				},
				afterRevoke ? null : access.token.get("sid"),
			);

			return {
				token: signed.token,
				expires: parseDatePeriod("1h").toISOString(),
			};
		}
		throw new errs.AssertionFailedError("Existing token contained invalid user data");
	},

	/**
	 * @param {Access} access
	 * @returns {Promise}
	 */
	revoke: async (access) => {
		const user = await userModel.query().findById(access.token.getUserId());
		if (!user) return;

		await userModel
			.query()
			.findById(user.id)
			.patch({ npmplus_revoked_sessions: [...user.npmplus_revoked_sessions, access.token.getSessionId()] });
	},

	/**
	 * Verify TOTP code and return full token
	 * @param {string} challengeToken
	 * @param {string} code
	 * @returns {Promise}
	 */
	verifyTotp: async (challengeToken, code) => {
		const Token = TokenModel();

		// Verify challenge token
		let tokenData;
		try {
			tokenData = await Token.load(challengeToken);
		} catch {
			throw new errs.AuthError("Invalid or expired challenge token");
		}

		await assertTokenSession(tokenData.sid);
		// Check scope
		if (tokenData.scope?.[0] !== "mfa-challenge") {
			throw new errs.AuthError("Invalid challenge token");
		}

		const userId = tokenData.attrs?.id;
		if (!userId) {
			throw new errs.AuthError("Invalid challenge token");
		}

		const user = await userModel
			.query()
			.where("id", userId)
			.andWhere("is_deleted", 0)
			.andWhere("is_disabled", 0)
			.first();
		if (!user || tokenData.iat <= user.npmplus_token_valid_after) {
			throw new errs.AuthError("Invalid challenge token");
		}

		// Verify TOTP code
		const valid = await mfa.verifyForLogin(userId, code);
		if (!valid) {
			throw new errs.PermissionError(ERROR_MESSAGE_INVALID_CODE, ERROR_MESSAGE_INVALID_CODE_I18N);
		}

		await consumeChallengeSession(tokenData.sid);
		const signed = await issueSessionToken(Token, {
			iss: "api",
			iat: await issuedAfter(user.npmplus_token_valid_after),
			attrs: {
				id: userId,
			},
			scope: ["user"],
			expiresIn: "1h",
		});

		return {
			token: signed.token,
			expires: parseDatePeriod("1h").toISOString(),
		};
	},
};
