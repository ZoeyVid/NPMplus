#!/usr/bin/env node

import { rm } from "node:fs/promises";
import app from "./app.js";
import db from "./db.js";
import internalCertificate from "./internal/certificate.js";
import { startCrowdsecHeartbeat } from "./internal/crowdsec.js";
import internalIpRanges from "./internal/ip_ranges.js";
import internalNginx from "./internal/nginx.js";
import { startTelemetry } from "./internal/security-telemetry.js";
import { global as logger } from "./logger.js";
import { migrateUp } from "./migrate.js";
import setup from "./setup.js";

async function appStart() {
	try {
		await migrateUp();
		await setup();

		await internalIpRanges.generateConfig([]);
		if (process.env.TRUST_CLOUDFLARE !== "true") {
			logger.info("Cloudflares IPs are NOT trusted");
		} else {
			logger.info("Cloudflares IPs are trusted");
		}
		await internalNginx.reload();

		await rm("/run/npmplus.sock", { force: true });
		const server = app.listen("/run/npmplus.sock", (err) => {
			if (err) throw err;
			logger.info(`Backend PID ${process.pid} listening on unix socket...`);
			internalCertificate.initTimer();
			startTelemetry();
			startCrowdsecHeartbeat();
			if (process.env.TRUST_CLOUDFLARE === "true") {
				internalIpRanges.initTimer();
				void internalIpRanges.fetch();
			}

			process.on("SIGTERM", () => {
				logger.info(`PID ${process.pid} received SIGTERM`);
				server.close(async () => {
					logger.info("Stopping.");
					await db().destroy();
					process.exit(0);
				});
			});
		});
	} catch (err) {
		logger.error(`Startup Error: ${err.message}`, err);
		setTimeout(appStart, 1000);
	}
}

try {
	await appStart();
} catch (err) {
	logger.fatal(err);
	process.exit(1);
}
