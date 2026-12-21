import express from "express";
import errs from "../lib/error.js";
import jwtdecode from "../lib/express/jwt-decode.js";
import requireLogin from "../lib/express/require-login.js";
import validate from "../lib/express/validate.js";
import { readSecret } from "../lib/helpers.js";
import { isSetup } from "../setup.js";
import auditLogRoutes from "./audit-log.js";
import crowdsecRoutes from "./crowdsec.js";
import accessListsRoutes from "./nginx/access_lists.js";
import certificatesHostsRoutes from "./nginx/certificates.js";
import deadHostsRoutes from "./nginx/dead_hosts.js";
import proxyHostsRoutes from "./nginx/proxy_hosts.js";
import redirectionHostsRoutes from "./nginx/redirection_hosts.js";
import streamsRoutes from "./nginx/streams.js";
import { proxyUpstreamsRoutes, streamUpstreamsRoutes } from "./nginx/upstreams.js";
import oidcRoutes from "./oidc.js";
import reportsRoutes from "./reports.js";
import schemaRoutes from "./schema.js";
import settingsRoutes from "./settings.js";
import tokensRoutes from "./tokens.js";
import usersRoutes from "./users.js";
import versionRoutes from "./version.js";

const router = express.Router({
	caseSensitive: true,
	strict: true,
	mergeParams: true,
});

const isOIDCenabled = Boolean(
	process.env.OIDC_REDIRECT_DOMAIN &&
		process.env.OIDC_ISSUER_URL &&
		(await readSecret("OIDC_CLIENT_ID")) &&
		(await readSecret("OIDC_CLIENT_SECRET")),
);

/**
 * Health Check
 * GET /api and /api/
 */
router.get(["/api", "/api/"], async (_, res /*, next*/) => {
	res.status(200).send({
		status: "OK",
		setup: await isSetup(),
		password: process.env.OIDC_DISABLE_PASSWORD === "false",
		oidc: isOIDCenabled,
	});
});

/**
 * Auth Check, used by the nginx auth_request directive
 * GET /api/auth
 */
router.get("/api/auth", requireLogin(), (_, res) => {
	res.sendStatus(200);
});

/**
 * Admin Auth Check, used by the nginx auth_request directive
 * GET /api/auth/admin
 */
router.get("/api/auth/admin", jwtdecode, validate, (_, res) => {
	res.locals.access.canAdmin();
	res.sendStatus(200);
});

router.options(/(?<path>.+)/u, (req, _, next) => next(new errs.ItemNotFoundError(req.params.path)));

router.use("/api/schema", schemaRoutes);
router.use("/api/tokens", tokensRoutes);
if (isOIDCenabled) router.use("/api/oidc", oidcRoutes);
router.use("/api/users", usersRoutes);
router.use("/api/audit-log", auditLogRoutes);
router.use("/api/crowdsec", crowdsecRoutes);
router.use("/api/reports", reportsRoutes);
router.use("/api/settings", settingsRoutes);
router.use("/api/version", versionRoutes);
router.use("/api/nginx/proxy-hosts", proxyHostsRoutes);
router.use("/api/nginx/redirection-hosts", redirectionHostsRoutes);
router.use("/api/nginx/dead-hosts", deadHostsRoutes);
router.use("/api/nginx/streams", streamsRoutes);
router.use("/api/nginx/proxy-upstreams", proxyUpstreamsRoutes);
router.use("/api/nginx/stream-upstreams", streamUpstreamsRoutes);
router.use("/api/nginx/access-lists", accessListsRoutes);
router.use("/api/nginx/certificates", certificatesHostsRoutes);

router.options(/(?<path>.+)/u, (req, _, next) => next(new errs.ItemNotFoundError(req.params.path)));

/**
 * API 404 for all other routes
 *
 * ALL /api/*
 */
router.all(/(?<path>.+)/u, (req, _, next) => {
	next(new errs.ItemNotFoundError(req.params.path));
});

export default router;
