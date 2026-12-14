import $RefParser from "@apidevtools/json-schema-ref-parser";
import PACKAGE from "../package.json" with { type: "json" };

/**
 * Compiles the schema, by dereferencing it, only once
 * and returns the memory cached value
 */
const compiledSchema = await $RefParser.dereference(`${import.meta.dirname}/swagger.json`, {
	mutateInputSchema: false,
});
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
