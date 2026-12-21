import { useQuery } from "@tanstack/react-query";
import { getUpstreams } from "src/api/backend";

const fetchUpstreams = (type, expand) => getUpstreams(type, expand);

const useUpstreams = (type, expand) =>
	useQuery({
		queryKey: [`${type}-upstreams`, { expand }],
		queryFn: () => fetchUpstreams(type, expand),
		staleTime: 60 * 1000,
	});

export { useUpstreams };
