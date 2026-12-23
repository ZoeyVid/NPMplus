import { useMutation, useQuery } from "@tanstack/react-query";
import { createStream, getStream, updateStream } from "src/api/backend";

const fetchStream = (id) => {
	if (id === "new") {
		return Promise.resolve({
			id: 0,
			createdOn: "",
			modifiedOn: "",
			ownerUserId: 0,
			incomingPort: "",
			forwardingHost: "",
			forwardingPort: "",
			tcpForwarding: true,
			udpForwarding: false,
			npmplusProxyProtocolForwarding: 0,
			npmplusProxyTls: false,
			npmplusAdvancedConfig: "",
			npmplusGroup: "",
			npmplusNotes: "",
			npmplusMtlsCertificateId: null,
			npmplusMtlsVerifyClientOptional: false,
			enabled: true,
			certificateId: null,
			npmplusName: "",
		});
	}
	return getStream(id);
};

const useStream = (id) => {
	return useQuery({
		queryKey: ["stream", id],
		queryFn: () => fetchStream(id),
		staleTime: 60 * 1000, // 1 minute
	});
};

const useSetStream = () =>
	useMutation({
		mutationFn: (values) => (values.id ? updateStream(values) : createStream(values)),
	});

export { useSetStream, useStream };
