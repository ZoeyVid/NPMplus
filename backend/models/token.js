/**
 NOTE: This is not a database table, this is a model of a Token object that can be created/loaded
 and then has abilities after that.
 */

import crypto from "node:crypto";
import { decodeJwt, jwtVerify, SignJWT } from "jose";
import { getSecretKey } from "../lib/config.js";
import errs from "../lib/error.js";
import { global as logger } from "../logger.js";

let secretKey;

export default () => {
	let tokenData = {};

	return {
		/**
		 * @param {Object}  payload
		 * @returns {Promise}
		 */
		create: async ({ expiresIn, ...payload }) => {
			if (!getSecretKey()) {
				logger.error("Secret key is empty!");
			}

			payload.jti = crypto.randomBytes(12).toString("base64url");
			secretKey ??= crypto.createSecretKey(getSecretKey(), "base64url");

			const iat = Math.floor(Date.now() / 1000);
			const token = await new SignJWT(payload)
				.setProtectedHeader({ alg: "HS512" })
				.setIssuedAt(iat)
				.setExpirationTime(iat + expiresIn)
				.sign(secretKey);
			return { token, expires: new Date(decodeJwt(token).exp * 1000).toISOString() };
		},

		/**
		 * @param {String} token
		 * @returns {Promise}
		 */
		load: async (token) => {
			if (!getSecretKey()) {
				logger.error("Secret key is empty!");
			}

			secretKey ??= crypto.createSecretKey(getSecretKey(), "base64url");

			try {
				({ payload: tokenData } = await jwtVerify(token, secretKey, {
					algorithms: ["HS512"],
					requiredClaims: ["uid", "scope", "jti", "iat", "exp"],
				}));
			} catch (err) {
				if (err.code === "ERR_JWT_EXPIRED") {
					throw new errs.PermissionError("Token has expired", undefined, { cause: err });
				}
				throw err;
			}

			return tokenData;
		},

		/**
		 * Does the token have the specified scope?
		 *
		 * @param   {String}  scope
		 * @returns {Boolean}
		 */
		hasScope: (scope) => tokenData.scope === scope,

		/**
		 * @param   [defaultValue]
		 * @returns {Integer}
		 */
		getUserId: (defaultValue) => tokenData.uid || defaultValue || 0,

		/**
		 * ID of the session, the jti of the first token of the session
		 *
		 * @returns {String}
		 */
		getSessionId: () => tokenData.sid ?? tokenData.jti,

		/**
		 * ID of this token
		 *
		 * @returns {String}
		 */
		getJti: () => tokenData.jti,

		/**
		 * Was this token created with a custom expires_in
		 *
		 * @returns {Boolean}
		 */
		hasCustomExpiry: () => tokenData.exp - tokenData.iat > 3601,
	};
};
