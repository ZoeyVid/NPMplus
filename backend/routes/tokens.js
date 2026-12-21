import { appendFile } from "node:fs/promises";
import process from "node:process";
import express from "express";
import { rateLimit } from "express-rate-limit";
import internalToken from "../internal/token.js";
import { revokeTokenSession } from "../internal/token-session.js";
import { backfillGravatarAvatar } from "../internal/user.js";
import errs from "../lib/error.js";
import jwtdecode from "../lib/express/jwt-decode.js";
import apiValidator from "../lib/validator/api.js";
import { debug, express as logger } from "../logger.js";
import { getValidationSchema } from "../schema/index.js";

const router = express.Router({
	caseSensitive: true,
	strict: true,
	mergeParams: true,
});

const logFailedLogin = async (req) => {
	if (process.env.LOGROTATE === "true") {
		try {
			await appendFile(
				"/data/nginx/logs/failed-logins.log",
				`${JSON.stringify({ time: new Date().toISOString(), ip: req.ip })}\n`,
			);
		} catch (err) {
			logger.error(`Failed to write failed-logins.log: ${err}`);
		}
	}
};

const limiter = rateLimit({
	windowMs: 5 * 60 * 1000,
	limit: 5,
	message: { error: { message: "Too many requests, please try again later." } },
	standardHeaders: "draft-8",
	legacyHeaders: false,
	ipv6Subnet: 48,
	skipSuccessfulRequests: true,
	// Only credential submissions consume the failed-login budget.
	skip: (req) => req.method !== "POST",
	handler: async (req, res, _, options) => {
		await logFailedLogin(req);
		res.status(options.statusCode).send(options.message);
	},
});

// Session discovery/refresh is automatic, including when no cookie exists.
// Bound it separately so those expected 401s cannot lock out password login.
const refreshLimiter = rateLimit({
	windowMs: 60 * 1000,
	limit: 60,
	message: { error: { message: "Too many session checks, please try again later." } },
	standardHeaders: "draft-8",
	legacyHeaders: false,
	ipv6Subnet: 48,
	skip: (req) => req.method !== "GET" && req.method !== "HEAD",
});
router.use(limiter, refreshLimiter);

router
	.route("/")

	/**
	 * GET /tokens
	 *
	 * Get a new Token, given they already have a token they want to refresh
	 * We also piggy back on to this method, allowing admins to get tokens
	 * for services like Job board and Worker.
	 */
	.get(jwtdecode, async (req, res, next) => {
		// Session discovery is anonymous by design; jwt-decode lets cookieless
		// requests through as an anonymous access, so answer 401 here instead
		// of letting getFreshToken hit its invalid-user-data assertion. These
		// expected 401s are budgeted by refreshLimiter, not the login limiter.
		if (!req.signedCookies?.["__Host-Http-token"]) {
			res.clearCookie("__Host-Http-token", {
				httpOnly: true,
				secure: true,
				sameSite: "Strict",
			});
			res.cookie("__Host-npmplus_oidc_no_redirect", "true", {
				secure: true,
				sameSite: "Strict",
				maxAge: 60 * 60 * 1000,
			});
			return res.status(401).send({ expires: new Date(0).toISOString() });
		}

		try {
			const data = await internalToken.getFreshToken(res.locals.access);

			res.cookie("__Host-Http-token", data.token, {
				signed: true,
				httpOnly: true,
				secure: true,
				sameSite: "Strict",
				expires: new Date(data.expires),
			});

			res.status(200).send({ expires: data.expires });
		} catch (err) {
			res.clearCookie("__Host-Http-token", {
				httpOnly: true,
				secure: true,
				sameSite: "Strict",
			});
			debug(logger, `${req.method.toUpperCase()} ${req.originalUrl}: ${err}`);
			next(err);
		}
	})

	/**
	 * POST /tokens
	 *
	 * Create a new Token
	 */
	.post(async (req, res) => {
		if (process.env.OIDC_DISABLE_PASSWORD === "true") {
			throw new errs.PermissionError("Non OIDC login is disabled");
		}

		const data = apiValidator(getValidationSchema("/tokens", "post"), req.body);
		const result = await internalToken.getTokenFromEmail(data);
		// users seeded without an avatar (installer initial-admin, restores)
		// self-heal here; the fetch runs in the background and must never
		// delay or fail the login itself
		backfillGravatarAvatar(data.identity).catch(() => {});
		const { token, ...responseBody } = result;

		if (result.requiresTotp) {
			res.cookie("__Host-Http-challenge_token", token, {
				signed: true,
				httpOnly: true,
				secure: true,
				sameSite: "Strict",
				expires: new Date(result.expires),
			});
		} else {
			res.cookie("__Host-Http-token", token, {
				signed: true,
				httpOnly: true,
				secure: true,
				sameSite: "Strict",
				expires: new Date(result.expires),
			});
		}

		res.status(200).send(responseBody);
	})

	/**
	 * DELETE /tokens
	 *
	 * Delete the Token
	 */
	.delete(async (req, res) => {
		await revokeTokenSession(req.signedCookies?.["__Host-Http-token"]);
		await revokeTokenSession(req.signedCookies?.["__Host-Http-challenge_token"]);
		res.clearCookie("__Host-Http-challenge_token", { httpOnly: true, secure: true, sameSite: "Strict" });
		res.clearCookie("__Host-npmplus_oidc_totp_required", { secure: true, sameSite: "Strict" });
		res.clearCookie("__Host-Http-token", {
			httpOnly: true,
			secure: true,
			sameSite: "Strict",
		});
		res.cookie("__Host-npmplus_oidc_no_redirect", "true", {
			secure: true,
			sameSite: "Strict",
			maxAge: 60 * 60 * 1000,
		});
		res.status(200).send({ expires: new Date(0).toISOString() });
	});

router
	.route("/totp")

	/**
	 * POST /tokens/totp
	 *
	 * Verify TOTP code and get full token
	 */
	.post(async (req, res) => {
		const { code } = apiValidator(getValidationSchema("/tokens/totp", "post"), req.body);
		const result = await internalToken.verifyTotp(req.signedCookies?.["__Host-Http-challenge_token"], code);
		const { token, ...responseBody } = result;

		res.cookie("__Host-Http-token", token, {
			signed: true,
			httpOnly: true,
			secure: true,
			sameSite: "Strict",
			expires: new Date(result.expires),
		});
		res.clearCookie("__Host-Http-challenge_token", {
			httpOnly: true,
			secure: true,
			sameSite: "Strict",
		});

		res.status(200).send(responseBody);
	});

router.use(async (err, req, _, next) => {
	if (req.method === "POST" && (err instanceof errs.PermissionError || err instanceof errs.AuthError)) {
		await logFailedLogin(req);
	}
	next(err);
});

export default router;
