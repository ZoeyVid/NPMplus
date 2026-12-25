import { useQuery } from "@tanstack/react-query";
import { getDeadHosts } from "src/api/backend";

const deadHostsTableQuery = {
	queryKey: ["dead-hosts", "table"],
	queryFn: () => getDeadHosts(["owner", "certificate", "mtls_certificate"]),
};

const useDeadHostsTable = () => useQuery(deadHostsTableQuery);

const useDeadHosts = () =>
	useQuery({
		queryKey: ["dead-hosts"],
		queryFn: () => getDeadHosts(),
		gcTime: 0,
	});

export { deadHostsTableQuery, useDeadHosts, useDeadHostsTable };
