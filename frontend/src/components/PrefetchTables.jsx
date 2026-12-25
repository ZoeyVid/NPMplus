import { usePrefetchQuery } from "@tanstack/react-query";
import { HasPermission } from "src/components";
import {
	accessListsTableQuery,
	auditLogsTableQuery,
	certificatesTableQuery,
	deadHostsTableQuery,
	proxyHostsTableQuery,
	redirectionHostsTableQuery,
	streamsTableQuery,
	upstreamsTableQuery,
	usersTableQuery,
} from "src/hooks";

const tables = [
	["proxyHosts", proxyHostsTableQuery],
	["npmplusProxyUpstreams", upstreamsTableQuery("proxy")],
	["accessLists", accessListsTableQuery],
	["redirectionHosts", redirectionHostsTableQuery],
	["deadHosts", deadHostsTableQuery],
	["streams", streamsTableQuery],
	["npmplusStreamUpstreams", upstreamsTableQuery("stream")],
	["certificates", certificatesTableQuery],
	["admin", usersTableQuery],
	["admin", auditLogsTableQuery(0, 25, "")],
];

const PrefetchTable = ({ query }) => {
	usePrefetchQuery({ ...query, gcTime: Number.POSITIVE_INFINITY });
	return null;
};

export const PrefetchTables = () =>
	tables.map(([section, query]) => (
		<HasPermission key={query.queryKey[0]} section={section} permission="view" hideError>
			<PrefetchTable query={query} />
		</HasPermission>
	));
