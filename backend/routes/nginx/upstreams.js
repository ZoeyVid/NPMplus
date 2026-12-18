import express from "express";
import { internalProxyUpstream, internalStreamUpstream } from "../../internal/upstream.js";
import idParam from "../../lib/express/id-param.js";
import jwtdecode from "../../lib/express/jwt-decode.js";
import validate from "../../lib/express/validate.js";

const createRouter = (internalUpstream) => {
	const router = express.Router({
		caseSensitive: true,
		strict: true,
		mergeParams: true,
	});

	router.param("upstream_id", idParam);

	/**
	 * /api/nginx/(proxy|stream)-upstreams
	 */
	router
		.route("/") // preferred so it doesn't apply to nonexistent routes

		/**
		 * GET /api/nginx/(proxy|stream)-upstreams
		 *
		 * Retrieve all upstreams
		 */
		.get(jwtdecode, validate, async (_, res) => {
			const rows = await internalUpstream.getAll(res.locals.access, res.locals.query.expand);
			res.status(200).send(rows);
		})

		/**
		 * POST /api/nginx/(proxy|stream)-upstreams
		 *
		 * Create a new upstream
		 */
		.post(jwtdecode, validate, async (_, res) => {
			const result = await internalUpstream.create(res.locals.access, res.locals.body);
			res.status(201).send(result);
		});

	/**
	 * Specific upstream
	 *
	 * /api/nginx/(proxy|stream)-upstreams/123
	 */
	router
		.route("/:upstream_id") // preferred so it doesn't apply to nonexistent routes

		/**
		 * GET /api/nginx/(proxy|stream)-upstreams/123
		 *
		 * Retrieve a specific upstream
		 */
		.get(jwtdecode, validate, async (_, res) => {
			const row = await internalUpstream.get(res.locals.access, {
				id: Number(res.locals.params.upstream_id),
			});
			res.status(200).send(row);
		})

		/**
		 * PUT /api/nginx/(proxy|stream)-upstreams/123
		 *
		 * Update an existing upstream
		 */
		.put(jwtdecode, validate, async (_, res) => {
			const result = await internalUpstream.update(res.locals.access, {
				...res.locals.body,
				id: Number(res.locals.params.upstream_id),
			});
			res.status(200).send(result);
		})

		/**
		 * DELETE /api/nginx/(proxy|stream)-upstreams/123
		 *
		 * Delete an upstream
		 */
		.delete(jwtdecode, validate, async (_, res) => {
			const result = await internalUpstream.delete(res.locals.access, {
				id: Number(res.locals.params.upstream_id),
			});
			res.status(200).send(result);
		});

	return router;
};

export const proxyUpstreamsRoutes = createRouter(internalProxyUpstream);
export const streamUpstreamsRoutes = createRouter(internalStreamUpstream);
