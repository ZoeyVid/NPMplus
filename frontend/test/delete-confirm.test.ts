// biome-ignore lint/correctness/noNodejsModules: this file is executed by Node's test runner.
import assert from "node:assert/strict";
// biome-ignore lint/correctness/noNodejsModules: this file is executed by Node's test runner.
import it from "node:test";
import { resolveConfirmContent } from "../src/modals/deleteConfirmContent.ts";

// Stand-in for the <T id="crowdsec.unban" /> node ActiveBans passes as confirmLabel.
const unbanLabel = { standIn: "crowdsec.unban" };

it("confirm button uses the caller's confirmLabel when provided (Unban, not Delete)", () => {
	const content = resolveConfirmContent(unbanLabel, undefined);
	assert.equal(content.kind, "node");
	assert.equal(content.value, unbanLabel);
});

it("confirm button falls back to the tTitle key when no confirmLabel is given", () => {
	const content = resolveConfirmContent(undefined, "crowdsec.some-action");
	assert.equal(content.kind, "key");
	assert.equal(content.value, "crowdsec.some-action");
});

it("confirm button defaults to action.delete when neither confirmLabel nor tTitle is given", () => {
	const content = resolveConfirmContent(undefined, undefined);
	assert.equal(content.kind, "key");
	assert.equal(content.value, "action.delete");
});
