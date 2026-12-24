import { useQuery } from "@tanstack/react-query";
import { getCertificate } from "src/api/backend";

const fetchCertificate = (id) => getCertificate(id);

const useCertificate = (id) =>
	useQuery({
		queryKey: ["certificate", id],
		queryFn: () => fetchCertificate(id),
	});

export { useCertificate };
