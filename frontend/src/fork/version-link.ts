const COMMIT_PATTERN = /^[0-9a-f]{7,40}$/iu;

export interface VersionGithubRef {
	type: "commit" | "releases/tag";
	ref: string;
}

export function versionGithubRef(version: string): VersionGithubRef {
	const tag = version.split("-").slice(0, 4).join("-");
	if (COMMIT_PATTERN.test(tag)) {
		return { type: "commit", ref: tag };
	}
	// Fork release tags are always v-prefixed, but the version API reports the
	// bare package version (e.g. "2.17.1-mangyan1.rc.1"). Add the prefix so the
	// footer links to a tag that exists instead of a 404.
	return { type: "releases/tag", ref: tag.startsWith("v") ? tag : `v${tag}` };
}
