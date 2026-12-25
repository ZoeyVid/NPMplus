import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { getAuditLogs } from "src/api/backend";

const useAuditLogsTable = (page, pageSize, query) =>
	useQuery({
		queryKey: ["audit-logs", "table", { page, pageSize, query }],
		queryFn: () => getAuditLogs(["user"], { page, page_size: pageSize, query }),
		placeholderData: keepPreviousData,
	});

export { useAuditLogsTable };
