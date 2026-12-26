import { useQuery } from "@tanstack/react-query";
import { getUpstreams } from "src/api/backend";

const upstreamsTableQuery = (type) => ({
	queryKey: [`${type}-upstreams`, "table"],
	queryFn: () => getUpstreams(type, ["owner", type === "proxy" ? "proxy_hosts" : "streams"]),
});

const useUpstreamsTable = (type) => useQuery(upstreamsTableQuery(type));

const useUpstreams = (type) =>
	useQuery({
		queryKey: [`${type}-upstreams`],
		queryFn: () => getUpstreams(type),
		gcTime: 0,
	});

export { upstreamsTableQuery, useUpstreams, useUpstreamsTable };
