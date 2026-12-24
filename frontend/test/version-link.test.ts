// biome-ignore lint/correctness/noNodejsModules: this file is executed by Node's test runner.
import assert from "node:assert/strict";
// biome-ignore lint/correctness/noNodejsModules: this file is executed by Node's test runner.
import it from "node:test";
import { versionGithubRef } from "../src/fork/version-link.ts";

it("release versions link to the v-prefixed fork tag, not a bare 404", () => {
	assert.deepEqual(versionGithubRef("2.17.1-mangyan1.rc.1"), {
		type: "releases/tag",
		ref: "v2.17.1-mangyan1.rc.1",
	});
});

it("dev-build commit shas keep a bare commit link", () => {
	assert.deepEqual(versionGithubRef("073a5cb"), {
		type: "commit",
		ref: "073a5cb",
	});
});

it("a version already carrying the v prefix is not doubled", () => {
	assert.deepEqual(versionGithubRef("v2.17.1-mangyan1.rc.1"), {
		type: "releases/tag",
		ref: "v2.17.1-mangyan1.rc.1",
	});
});
