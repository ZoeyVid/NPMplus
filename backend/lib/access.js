/**
 * "scope" in this file means "where did this token come from and what is using it". Tokens are created
 * with scope "user" (login) or "mfa-challenge". This is not to be confused with the "role" which could
 * be "user" or "admin".
 */

import { assertTokenSession } from "../internal/token-session.js";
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
	this.init = async () => {
		if (initialised) {
			return;
		}

		if (!tokenString) {
			throw new errs.PermissionError();
		}

		const tokenData = await Token.load(tokenString);

		// Logout revokes the database-backed session, not just the cookie, so a
		// replayed token from another device is dead too. Enforced per request.
		await assertTokenSession(tokenData.sid);

		// At this point we need to load the user from the DB and make sure they:
		// - exist (and not soft deleted)
		// - still have the appropriate scopes for this token
		// This is only required when the User ID is supplied or if the token scope has `user`
		if (tokenData.attrs.id || tokenData.scope?.includes("user")) {
			// Has token user id or token user scope
			const user = await userModel
				.query()
				.where("id", tokenData.attrs.id)
				.andWhere("is_deleted", 0)
				.andWhere("is_disabled", 0)
				.allowGraph("[permissions]")
				.withGraphFetched("[permissions]")
				.first();

			if (user) {
				if (
					tokenData.iat <= user.npmplus_token_valid_after ||
					user.npmplus_revoked_sessions.includes(Token.getSessionId())
				) {
					throw new errs.PermissionError("Token has been revoked");
				}

				// Fork tokens keep the array scope format. The user scope is
				// what a login session carries; MFA challenge tokens never
				// reach this branch because they have no uid.
				const scopes = Array.isArray(tokenData.scope) ? tokenData.scope : [tokenData.scope];
				if (!scopes.includes("user")) {
					throw new errs.PermissionError("Invalid token scope for User");
				}
				initialised = true;
				isAdmin = Boolean(user.npmplus_is_admin);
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
			// 0 is the anonymous-session sentinel from Token.getUserId(0), not a
			// real user id. Rejecting non-positive/non-integer ids keeps the
			// sentinel from authorizing anything if a route ever passes an
			// unvalidated id (e.g. canUser("0") on DELETE /users/0/sessions).
			const userId = Number(id);
			if (!Number.isInteger(userId) || userId < 1) throw new errs.PermissionError();
			if (isAdmin || userId === Token.getUserId(0)) return true;
			throw new errs.PermissionError();
		},

		/**
		 *
		 * @param   {Boolean}  [allowInternal]
		 * @returns {Promise}
		 */
		load: (allowInternal) => {
			if (!tokenString) {
				// A missing session is an anonymous access, not an authentication
				// failure: jwt-decode lets it through and routes answer 403 at
				// their permission check. 401-ing here (upstream's shape) treats
				// every anonymous visit as a dead session and stranded the UI in
				// a ghost session â€” see Rule 2 in tests/security-invariants.mjs.
				// Internal callers (setup) opt into a synthetic admin access.
				if (allowInternal) {
					initialised = true;
					isAdmin = true;
					permissions = { visibility: "all" };
					return true;
				}
				return null;
			}
			return this.init();
		},

		/**
		 *
		 * @param {String}  permission
		 * @returns {Boolean}
		 */
		can: (permission) => {
			const [type, required] = permission.split(":");
			// A permission string without a "type:level" shape has nothing to
			// match: without this guard `level === required` would compare two
			// undefineds and grant instead of failing closed.
			if (typeof required !== "string") throw new errs.PermissionError();
			const level = permissions[type];
			if (isAdmin || level === "manage" || level === required) return true;
			throw new errs.PermissionError();
		},
	};
}
