import { useQuery } from "@tanstack/react-query";
import { getCertificates } from "src/api/backend";

const certificatesTableQuery = {
	queryKey: ["certificates", "table"],
	queryFn: () =>
		getCertificates([
			"owner",
			"dead_hosts",
			"proxy_hosts",
			"redirection_hosts",
			"streams",
			"mtls_dead_hosts",
			"mtls_proxy_hosts",
			"mtls_redirection_hosts",
			"mtls_streams",
		]),
};

const useCertificatesTable = () => useQuery(certificatesTableQuery);

const useCertificates = () =>
	useQuery({
		queryKey: ["certificates"],
		queryFn: () => getCertificates(),
		gcTime: 0,
	});

export { certificatesTableQuery, useCertificates, useCertificatesTable };
