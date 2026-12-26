import { showUpstreamModal } from "src/modals";
import { findUpstream } from "src/modules/Forward";

export function DestinationFormatter({ type, value, scheme, host, upstreams }) {
	if (["path", "empty"].includes(scheme)) return value;

	const upstream = findUpstream(host, upstreams);
	if (upstream) {
		return (
			<button
				type="button"
				className="p-0 border-0 btn-link text-start"
				onClick={() => showUpstreamModal(type, upstream.id)}
			>
				{value}
			</button>
		);
	}

	if (["http", "https"].includes(scheme) && !host.startsWith("cu_") && !host.startsWith("up_")) {
		return (
			<a href={value} target="_blank" rel="noopener">
				{value}
			</a>
		);
	}

	return value;
}
