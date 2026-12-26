import { useQuery } from "@tanstack/react-query";
import { getProxyHost } from "src/api/backend";

const fetchProxyHost = (id) => {
	if (id === "new") {
		return Promise.resolve({
			id: 0,
			createdOn: "",
			modifiedOn: "",
			ownerUserId: 0,
			domainNames: [],
			forwardHost: "",
			forwardPort: null,
			accessLists: [],
			locations: [],
			certificateId: null,
			sslForced: false,
			advancedConfig: "",
			npmplusLocationConfig: "",
			npmplusGroup: "",
			npmplusNotes: "",
			npmplusMtlsCertificateId: null,
			npmplusMtlsVerifyClientOptional: false,
			npmplusMtlsBypassAuthRequest: false,
			npmplusHttp3Support: false,
			forwardScheme: "http",
			enabled: true,
			hstsEnabled: false,
			hstsSubdomains: false,
			npmplusNoindex: false,
			npmplusDisableCrowdsecAppsec: false,
			npmplusProxyResponseBuffering: "on_auto",
			npmplusDisableProxyRequestBuffering: false,
			npmplusUpstreamCompression: false,
			npmplusFancyindex: false,
			npmplusXFrameOptions: "SAMEORIGIN",
			npmplusAuthRequest: "none",
			npmplusAuthRequestUpstream: "",
			npmplusAccessListType: "public",
		});
	}
	return getProxyHost(id);
};

const useProxyHost = (id) =>
	useQuery({
		queryKey: ["proxy-host", id],
		queryFn: () => fetchProxyHost(id),
		gcTime: 0,
	});

export { useProxyHost };
