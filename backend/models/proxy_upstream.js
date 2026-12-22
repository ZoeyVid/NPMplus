// Objection Docs:
// http://vincit.github.io/objection.js/

import { Model } from "objection";
import db from "../db.js";
import { convertBoolFieldsToInt, convertIntFieldsToBool } from "../lib/helpers.js";
import now from "./now_helper.js";
import ProxyUpstreamServer from "./proxy_upstream_server.js";
import User from "./user.js";

Model.knex(db());

const boolFields = [
	"hash_consistent",
	"least_time_inflight",
	"random_two",
	"sticky_cookie",
	"sticky_httponly",
	"sticky_secure",
	"nginx_online",
];

class ProxyUpstream extends Model {
	$beforeInsert() {
		this.created_on = now();
		this.modified_on = now();

		this.nginx_err ??= "";
		this.npmplus_notes ??= "";
	}

	$beforeUpdate() {
		this.modified_on = now();
	}

	$parseDatabaseJson(json) {
		return convertIntFieldsToBool(super.$parseDatabaseJson(json), boolFields);
	}

	$formatDatabaseJson(json) {
		return super.$formatDatabaseJson(convertBoolFieldsToInt(json, boolFields));
	}

	static tableName = "npmplus_proxy_upstream";

	static get relationMappings() {
		return {
			owner: {
				relation: Model.HasOneRelation,
				modelClass: User,
				join: {
					from: "npmplus_proxy_upstream.owner_user_id",
					to: "user.id",
				},
			},
			servers: {
				relation: Model.HasManyRelation,
				modelClass: ProxyUpstreamServer,
				join: {
					from: "npmplus_proxy_upstream.id",
					to: "npmplus_proxy_upstream_server.upstream_id",
				},
				modify: (qb) => {
					qb.orderBy("npmplus_proxy_upstream_server.position");
				},
			},
		};
	}
}

export default ProxyUpstream;
