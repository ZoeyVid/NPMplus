import { useQuery } from "@tanstack/react-query";
import { getProxyHosts } from "src/api/backend";

const proxyHostsTableQuery = {
	queryKey: ["proxy-hosts", "table"],
	queryFn: () => getProxyHosts(["owner", "access_lists", "certificate", "mtls_certificate"]),
};

const useProxyHostsTable = () => useQuery(proxyHostsTableQuery);

const useProxyHosts = () =>
	useQuery({
		queryKey: ["proxy-hosts"],
		queryFn: () => getProxyHosts(),
		gcTime: 0,
	});

export { proxyHostsTableQuery, useProxyHosts, useProxyHostsTable };
