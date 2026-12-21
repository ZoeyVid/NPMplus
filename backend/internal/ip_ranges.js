import { readFile, writeFile } from "node:fs/promises";
import { fetchWithTimeout, readBoundedText } from "../lib/bounded-fetch.js";
import utils from "../lib/utils.js";
import { ipRanges as logger } from "../logger.js";
import pjson from "../package.json" with { type: "json" };
import internalNginx from "./nginx.js";

const regIpV4 = /^(?:[0-9]{1,3}\.){3}[0-9]{1,3}\/[0-9]{1,2}$/u;
const regIpV6 = /^[0-9a-fA-F:]+\/[0-9]{1,3}$/u;

const internalIpRanges = {
	interval_timeout: 1000 * 60 * 60,
	interval: null,
	interval_processing: false,

	initTimer: () => {
		if (internalIpRanges.interval) return;
		logger.info("IP Ranges Renewal Timer initialized");
		internalIpRanges.interval = setInterval(internalIpRanges.fetch, internalIpRanges.interval_timeout);
	},

	fetchUrl: async (url) => {
		const res = await fetchWithTimeout(url, { headers: { "User-Agent": `NPMplus/${pjson.version}` } }, 10_000);

		if (!res.ok) {
			throw new Error(`Status code: ${res.status}`);
		}

		return readBoundedText(res, 64 * 1024);
	},

	/**
	 * Triggered at startup and then later by a timer, this will fetch the ip ranges from services and apply them to nginx.
	 */
	fetch: async () => {
		if (internalIpRanges.interval_processing) {
			return;
		}

		internalIpRanges.interval_processing = true;
		logger.info("Fetching IP Ranges from online services...");

		try {
			const [v4Data, v6Data] = await Promise.all([
				internalIpRanges.fetchUrl("https://www.cloudflare.com/ips-v4"),
				internalIpRanges.fetchUrl("https://www.cloudflare.com/ips-v6"),
			]);

			const v4Ranges = v4Data
				.split("\n")
				.map((line) => line.trim())
				.filter((line) => regIpV4.test(line));
			const v6Ranges = v6Data
				.split("\n")
				.map((line) => line.trim())
				.filter((line) => regIpV6.test(line));
			if (v4Ranges.length === 0 || v6Ranges.length === 0) {
				throw new Error("Cloudflare returned no valid IP ranges");
			}

			const ip_ranges = [...v4Ranges, ...v6Ranges];

			if (await internalIpRanges.generateConfig(ip_ranges)) {
				await internalNginx.reload();
			}
		} catch (err) {
			logger.error(err.message);
		} finally {
			internalIpRanges.interval_processing = false;
		}
	},

	/**
	 * @param   {Array}  ip_ranges
	 * @returns {Promise<boolean>}
	 */
	generateConfig: async (ip_ranges) => {
		try {
			const newConfig = utils.reindent(
				await utils.renderEngine.renderFile("ip_ranges.conf", { ip_ranges, env: process.env }),
			);

			try {
				const oldConfig = await readFile("/data/nginx/ip_ranges.conf", {
					encoding: "utf8",
				});
				if (oldConfig === newConfig) {
					logger.info("Not updating trusted IP ranges");
					return false;
				}
			} catch {}

			await writeFile("/data/nginx/ip_ranges.conf", newConfig, { encoding: "utf8" });
			logger.info("Updated trusted IP ranges");
			return true;
		} catch (err) {
			logger.error(`Error updating trusted IP ranges: ${err.message}`);
			return false;
		}
	},
};

export default internalIpRanges;
