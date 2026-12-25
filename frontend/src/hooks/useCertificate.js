import { useQuery } from "@tanstack/react-query";
import { getCertificate } from "src/api/backend";

const useCertificate = (id) =>
	useQuery({
		queryKey: ["certificate", id],
		queryFn: () => getCertificate(id),
		gcTime: 0,
	});

export { useCertificate };
