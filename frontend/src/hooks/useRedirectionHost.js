import { useQuery } from "@tanstack/react-query";
import { getRedirectionHost } from "src/api/backend";

const fetchRedirectionHost = (id) => {
	if (id === "new") {
		return Promise.resolve({
			id: 0,
			createdOn: "",
			modifiedOn: "",
			ownerUserId: 0,
			domainNames: [],
			forwardDomainName: "",
			preservePath: false,
			certificateId: null,
			sslForced: false,
			advancedConfig: "",
			npmplusGroup: "",
			npmplusNotes: "",
			npmplusMtlsCertificateId: null,
			npmplusMtlsVerifyClientOptional: false,
			npmplusHttp3Support: false,
			forwardScheme: "$scheme",
			forwardHttpCode: 302,
			enabled: true,
			hstsEnabled: false,
			hstsSubdomains: false,
		});
	}
	return getRedirectionHost(id);
};

const useRedirectionHost = (id) =>
	useQuery({
		queryKey: ["redirection-host", id],
		queryFn: () => fetchRedirectionHost(id),
		gcTime: 0,
	});

export { useRedirectionHost };
