const upstreamPattern = /^up_(?<id>\d+)(?=\/|$)/u;

const findUpstream = (host, upstreams) =>
	upstreams?.find(({ id }) => id === Number(upstreamPattern.exec(host)?.groups.id));

const upstreamName = (host, upstreams) =>
	host.replace(upstreamPattern, (match) => findUpstream(host, upstreams)?.name ?? match);

const forwardSummary = ({ forwardScheme, forwardHost, forwardPort }, upstreams) => {
	if (forwardScheme === "empty") return "empty";
	if (!forwardHost) return "";
	if (forwardScheme !== "path") {
		const [host, ...path] = forwardHost.split("/");
		return [
			`${forwardScheme}://${upstreamName(host, upstreams)}${forwardPort ? `:${forwardPort}` : ""}`,
			...path,
		].join("/");
	}
	return forwardHost;
};

const forwardingSummary = ({ forwardingHost, forwardingPort }, upstreams) =>
	`${upstreamName(forwardingHost, upstreams)}${forwardingPort ? `:${forwardingPort}` : ""}`;

export { findUpstream, forwardingSummary, forwardSummary, upstreamName };
