import { useQuery } from "@tanstack/react-query";
import { testHttpCertificate } from "src/api/backend";

const useReachability = (domains) =>
	useQuery({
		queryKey: ["reachability", domains],
		queryFn: () => testHttpCertificate(domains),
		gcTime: 0,
		retry: false,
	});

export { useReachability };
