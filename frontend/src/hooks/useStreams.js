import { useQuery } from "@tanstack/react-query";
import { getStreams } from "src/api/backend";

const fetchStreams = (expand) => getStreams(expand);

const useStreams = (expand) =>
	useQuery({
		queryKey: ["streams", { expand }],
		queryFn: () => fetchStreams(expand),
	});

export { useStreams };
