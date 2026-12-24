import { useQuery } from "@tanstack/react-query";
import { getHostsReport } from "src/api/backend";

const fetchHostReport = () => getHostsReport();

const useHostReport = () =>
	useQuery({
		queryKey: ["host-report"],
		queryFn: fetchHostReport,
	});

export { useHostReport };
