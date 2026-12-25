import { useQuery } from "@tanstack/react-query";
import { getHostsReport } from "src/api/backend";

const useHostReport = () =>
	useQuery({
		queryKey: ["host-report"],
		queryFn: () => getHostsReport(),
	});

export { useHostReport };
