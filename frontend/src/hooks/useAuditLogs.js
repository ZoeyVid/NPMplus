import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { getAuditLogs } from "src/api/backend";

const auditLogsTableQuery = (page, pageSize, query) => ({
	queryKey: ["audit-logs", "table", { page, pageSize, query }],
	queryFn: () => getAuditLogs(["user"], { page, page_size: pageSize, query }),
});

const useAuditLogsTable = (page, pageSize, query) =>
	useQuery({
		...auditLogsTableQuery(page, pageSize, query),
		placeholderData: keepPreviousData,
	});

export { auditLogsTableQuery, useAuditLogsTable };
