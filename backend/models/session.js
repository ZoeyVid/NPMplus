// Objection Docs:
// http://vincit.github.io/objection.js/

import { Model } from "objection";
import db from "../db.js";
import now from "./now_helper.js";

Model.knex(db());

class Session extends Model {
	async $beforeInsert(queryContext) {
		this.created_on = now();
		this.modified_on = now();
		await Session.query(queryContext.transaction).where("expires_on", "<=", now()).delete();
	}

	$beforeUpdate() {
		this.modified_on = now();
	}

	static tableName = "npmplus_session";
}

export default Session;
