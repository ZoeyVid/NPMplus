import { useQuery } from "@tanstack/react-query";
import { getCertificate } from "src/api/backend";

const fetchCertificate = (id) => {
	if (id === "new") {
		return Promise.resolve({
			id: 0,
			createdOn: "",
			modifiedOn: "",
			ownerUserId: 0,
			provider: "",
			niceName: "",
			domainNames: [],
			expiresOn: "",
			npmplusReuseKey: false,
			npmplusDnsProvider: "",
			npmplusPropagationSeconds: null,
		});
	}
	return getCertificate(id);
};

const useCertificate = (id) =>
	useQuery({
		queryKey: ["certificate", id],
		queryFn: () => fetchCertificate(id),
		gcTime: 0,
	});

export { useCertificate };
