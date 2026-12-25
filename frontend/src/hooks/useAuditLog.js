import { useQuery } from "@tanstack/react-query";
import { getAuditLog } from "src/api/backend";

const useAuditLog = (id) =>
	useQuery({
		queryKey: ["audit-log", id],
		queryFn: () => getAuditLog(id, ["user"]),
		gcTime: 0,
	});

export { useAuditLog };
