#!/usr/bin/env node

import { writeFile } from "node:fs/promises";

const response = await fetch("https://raw.githubusercontent.com/jshttp/mime-db/master/db.json");
const db = await response.json();

const preferred = new Map();
for (const [type, data] of Object.entries(db)) {
	if (data.extensions === undefined) continue;

	const rank = {
		isNotOctetStream: type !== "application/octet-stream",
		isNotVendorOrExperimental: !type.includes("/vnd.") && !type.includes("/x-"),
		sourcePriority: ["nginx", "apache", undefined, "iana"].indexOf(data.source),
		mainTypePriority: ["application", "audio", "video"].indexOf(type.split("/")[0]),
		shortness: -type.length,
	};

	for (const extension of data.extensions) {
		const current = preferred.get(extension);
		if (current === undefined) {
			preferred.set(extension, { type, rank });
			continue;
		}

		for (const [criterion, value] of Object.entries(rank)) {
			if (value === current.rank[criterion]) continue;
			if (value > current.rank[criterion]) preferred.set(extension, { type, rank });
			break;
		}
	}
}

let width = 0;
for (const { type } of preferred.values()) width = Math.max(width, type.length + 1);

let mimeTypes = "types {\n";
for (const [type, data] of Object.entries(db)) {
	if (data.extensions === undefined) continue;

	const ownExtensions = [];
	for (const extension of data.extensions) if (preferred.get(extension).type === type) ownExtensions.push(extension);

	if (ownExtensions.length > 0) mimeTypes += `    ${type.padEnd(width)}${ownExtensions.join(" ")};\n`;
}
mimeTypes += "}\n";

await writeFile(new URL("mime.types", import.meta.url), mimeTypes);
