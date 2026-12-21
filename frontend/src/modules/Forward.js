const upstreamPattern = /^up_(?<id>\d+)(?=\/|$)/u;

const upstreamName = (host, upstreams) =>
	host.replace(
		upstreamPattern,
		(match, id) => upstreams?.find((upstream) => upstream.id === Number(id))?.name ?? match,
	);

const forwardSummary = ({ forwardScheme, forwardHost, forwardPort }, upstreams) => {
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

export { forwardingSummary, forwardSummary, upstreamName };
