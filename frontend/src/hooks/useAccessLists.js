import { useQuery } from "@tanstack/react-query";
import { getAccessLists } from "src/api/backend";

const accessListsTableQuery = {
	queryKey: ["access-lists", "table"],
	queryFn: () => getAccessLists(["owner", "items", "clients", "proxy_hosts"]),
};

const useAccessListsTable = () => useQuery(accessListsTableQuery);

const useAccessLists = () =>
	useQuery({
		queryKey: ["access-lists"],
		queryFn: () => getAccessLists(["items", "clients"]),
		gcTime: 0,
	});

export { accessListsTableQuery, useAccessLists, useAccessListsTable };
