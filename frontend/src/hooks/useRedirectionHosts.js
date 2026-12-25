import { useQuery } from "@tanstack/react-query";
import { getRedirectionHosts } from "src/api/backend";

const redirectionHostsTableQuery = {
	queryKey: ["redirection-hosts", "table"],
	queryFn: () => getRedirectionHosts(["owner", "certificate", "mtls_certificate"]),
};

const useRedirectionHostsTable = () => useQuery(redirectionHostsTableQuery);

const useRedirectionHosts = () =>
	useQuery({
		queryKey: ["redirection-hosts"],
		queryFn: () => getRedirectionHosts(),
		gcTime: 0,
	});

export { redirectionHostsTableQuery, useRedirectionHosts, useRedirectionHostsTable };
