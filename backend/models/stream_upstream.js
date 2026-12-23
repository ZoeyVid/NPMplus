// Objection Docs:
// http://vincit.github.io/objection.js/

import { Model } from "objection";
import db from "../db.js";
import { convertBoolFieldsToInt, convertIntFieldsToBool } from "../lib/helpers.js";
import now from "./now_helper.js";
import StreamUpstreamServer from "./stream_upstream_server.js";
import User from "./user.js";

Model.knex(db());

const boolFields = ["hash_consistent", "least_time_inflight", "random_two", "nginx_online"];

class StreamUpstream extends Model {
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

	static tableName = "npmplus_stream_upstream";

	static get relationMappings() {
		return {
			owner: {
				relation: Model.HasOneRelation,
				modelClass: User,
				join: {
					from: "npmplus_stream_upstream.owner_user_id",
					to: "user.id",
				},
			},
			servers: {
				relation: Model.HasManyRelation,
				modelClass: StreamUpstreamServer,
				join: {
					from: "npmplus_stream_upstream.id",
					to: "npmplus_stream_upstream_server.upstream_id",
				},
				modify: (qb) => {
					qb.orderBy("npmplus_stream_upstream_server.position");
				},
			},
		};
	}
}

export default StreamUpstream;
