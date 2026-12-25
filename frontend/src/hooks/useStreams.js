import { useQuery } from "@tanstack/react-query";
import { getStreams } from "src/api/backend";

const streamsTableQuery = {
	queryKey: ["streams", "table"],
	queryFn: () => getStreams(["owner", "certificate", "mtls_certificate"]),
};

const useStreamsTable = () => useQuery(streamsTableQuery);

const useStreams = () =>
	useQuery({
		queryKey: ["streams"],
		queryFn: () => getStreams(),
		gcTime: 0,
	});

export { streamsTableQuery, useStreams, useStreamsTable };
