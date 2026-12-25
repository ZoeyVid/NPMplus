#!/usr/bin/env node
// npmplus-host-detection — upgrade-time per-host detection pass.
//
// Classifies active proxy hosts from the recent nginx access log (alog format,
// see rootfs/usr/local/nginx/conf/nginx.conf log_format) and applies the
// conservative challenge policy: only clearly-API-only hosts are exempted from
// the AppSec bot challenge (npmplus_disable_crowdsec_appsec=1). Browser,
// mixed, unknown and inactive hosts keep the challenge on; inactive hosts are
// flagged in the report so the operator sees them. A database that predates
// the flag column (multi-version upgrade jump) degrades to report-only.
//
// Runs inside the npmplus container via `docker exec` using the image's node
// and the built-in node:sqlite module, reading the app's own database file.

import { DatabaseSync } from "node:sqlite";
import { createReadStream, existsSync, readdirSync } from "node:fs";
import { createInterface } from "node:readline";
import { join } from "node:path";

const FLAG_COLUMN = "npmplus_disable_crowdsec_appsec";
const DEFAULT_DB = "/data/npmplus/database.sqlite";
const DEFAULT_LOGS = "/data/nginx/logs";
const DEFAULT_DAYS = 7;
const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

// alog: [time] $host[:port] $remote_addr $request_time "$request" $status
//       $bytes_sent "$referer" "$user_agent" "$remote_user" "$content_type" ...
const LINE_RE =
	/^\[([^\]]*)\]\s+(\S+)\s+\S+\s+\S+\s+"[^"]*"\s+(\d{3})\s+\d+\s+"[^"]*"\s+"((?:[^"\\]|\\.)*)"\s+"[^"]*"\s+"([^"]*)"/;

function parseLogTime(field) {
	const m = /^(\d{2})\/(\w{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2})\s+([+-]\d{4})$/.exec(field);
	if (!m) return null;
	const month = MONTHS[m[2]];
	if (month === undefined) return null;
	const sign = m[7][0] === "-" ? -1 : 1;
	const offset = sign * (Number(m[7].slice(1, 3)) * 3600 + Number(m[7].slice(3, 5)) * 60) * 1000;
	return Date.UTC(Number(m[3]), month, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6])) - offset;
}

function logHost(token) {
	// $host$is_request_port$request_port — strip a trailing :port, keep bare names/IPv4.
	return token.replace(/:\d+$/, "").toLowerCase();
}

function isBrowserUa(ua) {
	return /Mozilla\/5\.0/.test(ua) && /(Chrome|Chromium|Firefox|Safari|Edg|OPR|SamsungBrowser|FxiOS)/.test(ua);
}

function isApiContent(contentType) {
	return /^(application|text)\/(json|xml|x-ndjson|graphql|grpc|x-protobuf|[a-z.+-]+\+(json|xml))/i.test(contentType);
}

export function classifyHost(logRows) {
	if (!logRows || logRows.length === 0) return { classification: "browser", inactive: true };
	const html = logRows.some((row) => row.html);
	const browser = logRows.some((row) => row.browserUa);
	const api = logRows.some((row) => row.api);
	if ((html || browser) && api) return { classification: "mixed", inactive: false };
	if (html || browser) return { classification: "browser", inactive: false };
	if (api) return { classification: "api-only", inactive: false };
	// Traffic with neither a browser nor a recognised API signal: protect.
	return { classification: "mixed", inactive: false };
}

function parseArgs(argv) {
	const opts = { db: DEFAULT_DB, logs: DEFAULT_LOGS, days: DEFAULT_DAYS, apply: false, setFlag: false, hostId: null, value: null };
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--apply") opts.apply = true;
		else if (arg === "--set-flag") opts.setFlag = true;
		else if (arg === "--db") opts.db = argv[(i += 1)];
		else if (arg === "--logs") opts.logs = argv[(i += 1)];
		else if (arg === "--days") opts.days = Number(argv[(i += 1)]);
		else if (arg === "--host-id") opts.hostId = Number(argv[(i += 1)]);
		else if (arg === "--value") opts.value = Number(argv[(i += 1)]);
		else {
			process.stderr.write(`npmplus-host-detection: unknown argument: ${arg}\n`);
			process.exit(2);
		}
	}
	if (!Number.isFinite(opts.days) || opts.days <= 0) opts.days = DEFAULT_DAYS;
	return opts;
}

function tableColumns(db, table) {
	const row = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`).get(table);
	if (!row) return null;
	return db.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name);
}

function hostDomainMap(db) {
	// Shipped schema (2026-12): proxy_host.domain_names is a JSON-array TEXT column
	// and hosts are soft-deleted via is_deleted; deleted hosts must not appear in
	// the report or receive flag writes.
	const hosts = db.prepare("SELECT id, domain_names, enabled FROM proxy_host WHERE is_deleted = 0").all();
	const byHost = new Map();
	for (const host of hosts) {
		let names = [];
		try {
			const parsed = JSON.parse(host.domain_names);
			if (Array.isArray(parsed)) names = parsed;
		} catch {
			// not JSON — fall through to comma-split
		}
		if (names.length === 0) names = String(host.domain_names ?? "").split(",");
		host.display = names.map((name) => String(name).trim()).join(",");
		for (const domain of names) {
			const name = String(domain).trim().toLowerCase();
			if (name) byHost.set(name, host.id);
		}
	}
	// Extra hostnames are optional and only present on installs that use them.
	if (tableColumns(db, "proxy_host_for_domain")) {
		for (const row of db.prepare("SELECT proxy_id, domain FROM proxy_host_for_domain").all()) {
			const name = String(row.domain ?? "").trim().toLowerCase();
			if (name) byHost.set(name, row.proxy_id);
		}
	}
	return { hosts, byHost };
}

async function collectSignals(logsDir, byHost, cutoff) {
	const signals = new Map();
	if (!existsSync(logsDir)) return signals;
	for (const file of readdirSync(logsDir)) {
		if (!file.endsWith(".log")) continue;
		const rl = createInterface({ input: createReadStream(join(logsDir, file)), crlfDelay: Infinity });
		for await (const line of rl) {
			const m = LINE_RE.exec(line);
			if (!m) continue;
			const when = parseLogTime(m[1]);
			if (when !== null && when < cutoff) continue; // unparsable timestamps stay in the window (conservative)
			const hostId = byHost.get(logHost(m[2]));
			if (hostId === undefined) continue;
			const contentType = m[5];
			if (!signals.has(hostId)) signals.set(hostId, []);
			signals.get(hostId).push({
				html: /^text\/html/i.test(contentType),
				api: isApiContent(contentType),
				browserUa: isBrowserUa(m[4]),
			});
		}
	}
	return signals;
}

function exclusionCommand(dbPath, hostId) {
	return `docker exec npmplus node /usr/local/bin/npmplus-host-detection.mjs --set-flag --db ${dbPath} --host-id ${hostId} --value <0|1>`;
}

async function runDetectionPass(opts) {
	const db = new DatabaseSync(opts.db);
	db.exec("PRAGMA busy_timeout = 5000"); // the application engine keeps writing during an update
	try {
		const columns = tableColumns(db, "proxy_host");
		if (!columns) {
			process.stdout.write("mode: report-only (no proxy_host table found in the application database)\n");
			return;
		}
		const legacy = !columns.includes(FLAG_COLUMN);
		const { hosts, byHost } = hostDomainMap(db);
		const cutoff = Date.now() - opts.days * 86400000;
		const signals = await collectSignals(opts.logs, byHost, cutoff);

		process.stdout.write(
			`npmplus-host-detection: ${opts.days}-day window over ${opts.logs}; mode: ${legacy || !opts.apply ? "report-only (legacy database schema — flag column missing)" : "apply"}\n`,
		);
		process.stdout.write("host\tclassification\taction\texclusion-command\n");

		const writes = [];
		for (const host of hosts) {
			if (!host.enabled) {
				process.stdout.write(`${host.display}	-	skipped-disabled	-\n`);
				continue;
			}
			const { classification, inactive } = classifyHost(signals.get(host.id) ?? []);
			let action;
			if (classification === "api-only") action = "exempt-challenge";
			else if (inactive) action = "challenge-on (inactive default)";
			else action = "challenge-on";
			if (legacy) action += " (not applied — report-only)";
			process.stdout.write(`${host.display}	${classification}	${action}	${exclusionCommand(opts.db, host.id)}\n`);
			if (!legacy) writes.push([classification === "api-only" ? 1 : 0, host.id]);
		}

		if (writes.length > 0 && opts.apply && !legacy) {
			const update = db.prepare(`UPDATE proxy_host SET ${FLAG_COLUMN} = ? WHERE id = ?`);
			db.exec("BEGIN IMMEDIATE");
			try {
				for (const [value, id] of writes) update.run(value, id);
				db.exec("COMMIT");
			} catch (error) {
				db.exec("ROLLBACK");
				throw error;
			}
			process.stdout.write(`applied ${writes.length} host flag updates in one transaction (rollback: the --update snapshot)\n`);
		}
	} finally {
		db.close();
	}
}

const opts = parseArgs(process.argv.slice(2));
if (opts.setFlag) {
	if (!Number.isInteger(opts.hostId) || (opts.value !== 0 && opts.value !== 1)) {
		process.stderr.write("npmplus-host-detection: --set-flag needs --host-id <id> --value <0|1>\n");
		process.exit(2);
	}
	const db = new DatabaseSync(opts.db);
	try {
		const columns = tableColumns(db, "proxy_host");
		if (!columns || !columns.includes(FLAG_COLUMN)) {
			process.stdout.write("mode: report-only (database predates the AppSec flag column)\n");
			process.exit(0);
		}
		const result = db.prepare(`UPDATE proxy_host SET ${FLAG_COLUMN} = ? WHERE id = ?`).run(opts.value, opts.hostId);
		process.stdout.write(`set ${FLAG_COLUMN}=${opts.value} for ${result.changes} host row(s)\n`);
	} finally {
		db.close();
	}
} else {
	await runDetectionPass(opts);
}
