import { useQuery } from "@tanstack/react-query";
import { getCertificateDNSProviders } from "src/api/backend";

const useDnsProviders = () =>
	useQuery({
		queryKey: ["dns-providers"],
		queryFn: () => getCertificateDNSProviders(),
		gcTime: 0,
	});

export { useDnsProviders };
