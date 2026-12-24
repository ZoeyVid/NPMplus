import { useQuery } from "@tanstack/react-query";
import { getAuditLog } from "src/api/backend";

const fetchAuditLog = (id) => getAuditLog(id, ["user"]);

const useAuditLog = (id) =>
	useQuery({
		queryKey: ["audit-log", id],
		queryFn: () => fetchAuditLog(id),
	});

export { useAuditLog };
