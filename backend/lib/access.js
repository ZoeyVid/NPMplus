/**
 * "scope" in this file means "where did this token come from and what is using it". Tokens are created
 * with scope "user" (login) or "mfa-challenge". This is not to be confused with the "role" which could
 * be "user" or "admin".
 */

import now from "../models/now_helper.js";
import sessionModel from "../models/session.js";
import TokenModel from "../models/token.js";
import userModel from "../models/user.js";
import errs from "./error.js";

export default function (tokenString, client) {
	const Token = TokenModel();
	let initialised = false;
	let isAdmin = false;
	let permissions = {};

	/**
	 * Loads the Token object from the token string
	 *
	 * @returns {Promise}
	 */
	const init = async () => {
		if (initialised) {
			return;
		}

		if (!tokenString) {
			throw new errs.PermissionError();
		}

		const tokenData = await Token.load(tokenString);

		// At this point we need to load the user from the DB and make sure they:
		// - exist (and not soft deleted)
		// - still have the appropriate scopes for this token
		// This is only required when the User ID is supplied or if the token scope has `user`
		if (tokenData.uid || tokenData.scope === "user") {
			// Has token user id or token user scope
			const user = await userModel
				.query()
				.where("id", tokenData.uid)
				.andWhere("is_disabled", 0)
				.allowGraph("[permissions]")
				.withGraphFetched("[permissions]")
				.first();

			if (user) {
				const session = await sessionModel
					.query()
					.findById(Token.getSessionId())
					.where("user_id", user.id)
					.andWhere("expires_on", ">", now());
				if (!session || (session.jti !== tokenData.jti && session.prev_jti !== tokenData.jti)) {
					throw new errs.PermissionError("Token has been revoked");
				}
				if (session.jti === tokenData.jti && session.prev_jti) {
					await sessionModel.query().findById(session.id).where("jti", tokenData.jti).patch({ prev_jti: "" });
				}

				// make sure user has all scopes of the token
				if (tokenData.scope !== "user") throw new errs.PermissionError("Invalid token scope for User");
				isAdmin = user.npmplus_is_admin;
				permissions = user.permissions ?? {};
			} else {
				throw new errs.PermissionError("User cannot be loaded for Token");
			}
		}
		initialised = true;
	};

	return {
		token: Token,
		client,

		get visibility() {
			return isAdmin ? "all" : permissions.visibility;
		},

		/**
		 *
		 * @returns {Boolean}
		 */
		canAdmin: () => {
			if (isAdmin) return true;
			throw new errs.PermissionError();
		},

		/**
		 *
		 * @param   {Integer}  id
		 * @returns {Boolean}
		 */
		canUser: (id) => {
			if (isAdmin || Number(id) === Token.getUserId(0)) return true;
			throw new errs.PermissionError();
		},

		/**
		 *
		 * @param   {Boolean}  [allowInternal]
		 * @returns {Promise}
		 */
		load: (allowInternal) => {
			if (!tokenString && allowInternal) {
				initialised = true;
				isAdmin = true;
				permissions = { visibility: "all" };
			}
			return init();
		},

		/**
		 *
		 * @param {String}  permission
		 * @returns {Boolean}
		 */
		can: (permission) => {
			const [type, required] = permission.split(":");
			const level = permissions[type];
			if (isAdmin || level === "manage" || level === required) return true;
			throw new errs.PermissionError();
		},
	};
}
