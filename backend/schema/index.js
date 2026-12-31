import { readFileSync } from "node:fs";
import PACKAGE from "../package.json" with { type: "json" };

const loadSchema = (ref, base) => {
	const url = new URL(ref, base);
	let schema = JSON.parse(readFileSync(url, "utf8"));
	for (const key of url.hash.split("/").slice(1)) schema = schema[key];
	return JSON.parse(JSON.stringify(schema), (_key, value) => (value?.$ref ? loadSchema(value.$ref, url) : value));
};

/**
 * Compiles the schema, by dereferencing it, only once
 * and returns the memory cached value
 */
const compiledSchema = loadSchema("swagger.json", import.meta.url);
compiledSchema.info.version = PACKAGE.version;

const querySchemas = {};

const getQuerySchema = (path, method) => {
	const key = `${method} ${path}`;
	if (querySchemas[key]) return querySchemas[key];
	querySchemas[key] = { type: "object", additionalProperties: false, properties: {}, required: [] };
	for (const { name, schema, required } of compiledSchema.paths[path]?.[method]?.parameters?.filter(
		(parameter) => parameter.in === "query",
	) ?? []) {
		querySchemas[key].properties[name] = schema;
		if (required) querySchemas[key].required.push(name);
	}
	return querySchemas[key];
};

export { compiledSchema, getQuerySchema };
