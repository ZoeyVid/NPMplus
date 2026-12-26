import express from "express";
import { registerAlerts } from "./crowdsec/alerts.js";
import { registerAnubis } from "./crowdsec/anubis.js";
import { registerAttackers } from "./crowdsec/attackers.js";
import { registerBotMode } from "./crowdsec/bot-mode.js";
import { registerCrs } from "./crowdsec/crs.js";
import { registerDecisions } from "./crowdsec/decisions.js";
import { registerInsights } from "./crowdsec/insights.js";
import { registerLogs } from "./crowdsec/logs.js";

const router = express.Router({ caseSensitive: true, strict: true, mergeParams: true });

registerAnubis(router);
registerBotMode(router);
registerLogs(router);
registerCrs(router);
registerAlerts(router);
registerAttackers(router);
registerDecisions(router);
registerInsights(router);

export default router;
