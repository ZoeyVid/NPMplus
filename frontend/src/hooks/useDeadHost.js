import { useMutation, useQuery } from "@tanstack/react-query";
import { createDeadHost, getDeadHost, updateDeadHost } from "src/api/backend";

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

const useDeadHost = (id) => {
	return useQuery({
		queryKey: ["dead-host", id],
		queryFn: () => fetchDeadHost(id),
		staleTime: 60 * 1000, // 1 minute
	});
};

const useSetDeadHost = () =>
	useMutation({
		mutationFn: (values) => (values.id ? updateDeadHost(values) : createDeadHost(values)),
	});

export { useDeadHost, useSetDeadHost };
