// biome-ignore lint/correctness/noNodejsModules: this file is executed by Node's test runner.
import assert from "node:assert/strict";
// biome-ignore lint/correctness/noNodejsModules: this file is executed by Node's test runner.
import { readFileSync } from "node:fs";
// biome-ignore lint/correctness/noNodejsModules: this file is executed by Node's test runner.
import it from "node:test";
import { camelizeKeys } from "../src/api/backend/caseConvert.js";
import { appsecToggleUpdate, hostChallengeState, hostToUpdatePayload } from "../src/pages/Crowdsec/hostAppsec.ts";

// The dashboard hosts tab derives every proxy host's challenge state from the
// raw wire column npmplus_disable_crowdsec_appsec. Fixtures are seeded with
// that raw column name and pushed through the real camelize transform the API
// layer applies in transit, so a wire/camel field-name drift fails here rather
// than silently exempting a host in production.
const wireHost = (overrides: Record<string, unknown> = {}) =>
	camelizeKeys({
		id: 7,
		domain_names: ["app.example.com"],
		enabled: true,
		npmplus_disable_crowdsec_appsec: false,
		...overrides,
	});

it("a proxy host is challenge-exempt only when its AppSec-disable flag is explicitly true", () => {
	assert.equal(hostChallengeState(wireHost()), "protected");
	assert.equal(hostChallengeState(wireHost({ npmplus_disable_crowdsec_appsec: true })), "exempt");
	// Fail toward protecting: a null or absent column is not an exemption.
	assert.equal(hostChallengeState(wireHost({ npmplus_disable_crowdsec_appsec: null })), "protected");
	assert.equal(hostChallengeState(camelizeKeys({ id: 8, enabled: true })), "protected");
});

it("toggling a host flips the AppSec flag and round-trips through the proxy-host PUT", () => {
	const host = wireHost({ npmplus_disable_crowdsec_appsec: false });
	const update = appsecToggleUpdate(host);
	// updateProxyHost routes the PUT to /nginx/proxy-hosts/:id (it strips the id
	// out of the body) and carries the flipped flag; nginx regenerates from it.
	assert.equal(update.id, 7);
	assert.equal(update.npmplusDisableCrowdsecAppsec, true);
	// Round-trip: toggling the updated host restores the original value.
	const back = appsecToggleUpdate({ ...host, ...update });
	assert.equal(back.npmplusDisableCrowdsecAppsec, false);
});

it("hostToUpdatePayload re-sends every editable field and re-derives access lists and locations", () => {
	const host = camelizeKeys({
		id: 7,
		domain_names: ["app.example.com"],
		enabled: true,
		forward_scheme: "http",
		forward_host: "127.0.0.1",
		forward_port: 8080,
		npmplus_disable_crowdsec_appsec: false,
		npmplus_access_list_type: "custom",
		access_lists: [{ id: 1 }, { id: 2 }],
		locations: [
			{
				id: 10,
				proxy_host_id: 7,
				path: "/app",
				forward_scheme: "http",
				forward_port: 8081,
				npmplus_access_list_type: "custom",
				access_lists: [{ id: 3 }],
			},
			{ id: 11, proxy_host_id: 7, path: "   ", access_lists: [] },
		],
		created_on: "2026-01-01T00:00:00.000Z",
		owner_user_id: 1,
		meta: { foo: "bar" },
	});
	const payload = hostToUpdatePayload(host);

	// The id rides along for updateProxyHost's routing; editable fields carry
	// through at their current value so the backend patches nothing but the flag.
	assert.equal(payload.id, 7);
	assert.equal(payload.forwardHost, "127.0.0.1");
	assert.deepEqual(payload.domainNames, ["app.example.com"]);
	// Host access lists are re-derived from the relation; type "custom" keeps them.
	assert.deepEqual(payload.npmplusAccessListIds, [1, 2]);
	// Whitespace-only paths are dropped, exactly as the modal filters them.
	assert.equal(payload.locations.length, 1);
	const [loc] = payload.locations;
	assert.equal(loc.path, "/app");
	assert.equal(loc.forwardPort, 8081);
	// Location id/proxyHostId/accessLists are stripped; ids re-derived + type-gated.
	assert.ok(!("id" in loc));
	assert.ok(!("proxyHostId" in loc));
	assert.deepEqual(loc.npmplusAccessListIds, [3]);
	// Read-only / non-editable columns never ride the body: the PUT schema is
	// additionalProperties:false, so a single stray field is a hard 400.
	assert.ok(!("createdOn" in payload));
	assert.ok(!("ownerUserId" in payload));
	assert.ok(!("enabled" in payload));
	assert.ok(!("meta" in payload));

	// A public host sends no host-level access-list ids.
	const publicPayload = hostToUpdatePayload(
		camelizeKeys({ id: 8, npmplus_access_list_type: "public", access_lists: [{ id: 9 }] }),
	);
	assert.deepEqual(publicPayload.npmplusAccessListIds, []);
});

it("the hosts tab and its panel strings have English labels", () => {
	// The hosts tab and panel render these ids directly; a missing key would
	// surface as a raw id in the UI.
	const file = new URL("../translations/ui/en.json", import.meta.url);
	const messages = JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
	for (const key of [
		"crowdsec.tabs.hosts",
		"crowdsec.hosts.title",
		"crowdsec.hosts.description",
		"crowdsec.hosts.state-protected",
		"crowdsec.hosts.state-exempt",
	])
		assert.ok(messages[key], `${key} has no English label`);
});
