import { compiledSchema, getQuerySchema } from "../../schema/index.js";
import errs from "../error.js";
import apiValidator from "../validator/api.js";

const apiPrefix = /^\/api/u;
const trailingSlash = /\/$/u;
const pathParams = /:(?<name>\w+)/gu;

export default (req, res, next) => {
	const path =
		`${req.baseUrl}${req.route.path}`
			.replace(apiPrefix, "")
			.replace(trailingSlash, "")
			.replaceAll(pathParams, "{$<name>}") || "/";
	const method = req.method === "HEAD" ? "get" : req.method.toLowerCase();

	const operation = compiledSchema.paths[path]?.[method];
	if (!operation) throw new errs.InternalError(`No schema for ${method.toUpperCase()} ${path}`);
	res.locals.params = {};
	for (const { name, schema } of operation.parameters?.filter((parameter) => parameter.in === "path") ?? []) {
		res.locals.params[name] = apiValidator(schema, req.params[name], name);
	}

	const query = { ...req.query };
	for (const { name, explode } of operation.parameters?.filter((parameter) => parameter.in === "query") ?? []) {
		if (explode === false && typeof query[name] === "string") query[name] = query[name].split(",");
	}
	res.locals.query = apiValidator(getQuerySchema(path, method), query);

	if (!operation.requestBody && (req.get("transfer-encoding") || Number(req.get("content-length")) > 0)) {
		throw new errs.ValidationError("Request body is not allowed");
	}
	const bodySchema = operation.requestBody?.content?.["application/json"]?.schema;
	if (bodySchema) res.locals.body = apiValidator(bodySchema, req.body);

	next();
};
