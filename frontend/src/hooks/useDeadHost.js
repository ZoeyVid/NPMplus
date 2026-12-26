import { useQuery } from "@tanstack/react-query";
import { getDeadHost } from "src/api/backend";

const fetchDeadHost = (id) => {
	if (id === "new") {
		return Promise.resolve({
			id: 0,
			createdOn: "",
			modifiedOn: "",
			ownerUserId: 0,
			domainNames: [],
			certificateId: null,
			sslForced: false,
			advancedConfig: "",
			npmplusGroup: "",
			npmplusNotes: "",
			npmplusMtlsCertificateId: null,
			npmplusMtlsVerifyClientOptional: false,
			npmplusHttp3Support: false,
			enabled: true,
			hstsEnabled: false,
			hstsSubdomains: false,
		});
	}
	return getDeadHost(id);
};

const useDeadHost = (id) =>
	useQuery({
		queryKey: ["dead-host", id],
		queryFn: () => fetchDeadHost(id),
		gcTime: 0,
	});

export { useDeadHost };
