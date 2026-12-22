// Objection Docs:
// http://vincit.github.io/objection.js/

import { Model } from "objection";
import db from "../db.js";
import { certificateFields, convertBoolFieldsToInt, convertIntFieldsToBool } from "../lib/helpers.js";
import Certificate from "./certificate.js";
import now from "./now_helper.js";
import User from "./user.js";

Model.knex(db());

const boolFields = [
	"enabled",
	"tcp_forwarding",
	"udp_forwarding",
	"npmplus_proxy_tls",
	"npmplus_nginx_online",
	"npmplus_mtls_verify_client_optional",
];

class Stream extends Model {
	$beforeInsert() {
		this.created_on = now();
		this.modified_on = now();

		this.npmplus_advanced_config ??= "";
		this.npmplus_nginx_err ??= "";
		this.npmplus_notes ??= "";
	}

	$beforeUpdate() {
		this.modified_on = now();
	}

	$parseDatabaseJson(json) {
		const { is_deleted, meta, ...thisJson } = super.$parseDatabaseJson(json);
		return convertIntFieldsToBool(thisJson, boolFields);
	}

	$formatDatabaseJson(json) {
		for (const key of certificateFields) delete json[key];
		const { domain_names, ...thisJson } = convertBoolFieldsToInt(json, boolFields);
		return super.$formatDatabaseJson(thisJson);
	}

	static tableName = "stream";

	static jsonAttributes = ["meta"];

	static get relationMappings() {
		return {
			owner: {
				relation: Model.HasOneRelation,
				modelClass: User,
				join: {
					from: "stream.owner_user_id",
					to: "user.id",
				},
			},
			certificate: {
				relation: Model.HasOneRelation,
				modelClass: Certificate,
				join: {
					from: "stream.certificate_id",
					to: "certificate.id",
				},
			},
			mtls_certificate: {
				relation: Model.HasOneRelation,
				modelClass: Certificate,
				join: {
					from: "stream.npmplus_mtls_certificate_id",
					to: "certificate.id",
				},
			},
		};
	}
}

export default Stream;
