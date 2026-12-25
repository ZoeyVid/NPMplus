import { useMutation, useQuery } from "@tanstack/react-query";
import { createUpstream, getUpstream, updateUpstream } from "src/api/backend";

const fetchUpstream = (type, id) => {
	if (id === "new") {
		return Promise.resolve({
			id: 0,
			createdOn: "",
			modifiedOn: "",
			ownerUserId: 0,
			name: "",
			method: "round_robin",
			hashKey: "",
			hashConsistent: false,
			leastTimeMode: type === "proxy" ? "header" : "connect",
			leastTimeInflight: false,
			randomTwo: false,
			stickyCookie: false,
			stickyCookieName: "",
			stickyExpires: "",
			stickyDomain: "",
			stickyPath: "",
			stickyHttponly: false,
			stickySecure: false,
			stickySamesite: "",
			npmplusGroup: "",
			npmplusNotes: "",
			servers: [],
		});
	}
	return getUpstream(type, id);
};

const useUpstream = (type, id) =>
	useQuery({
		queryKey: [`${type}-upstream`, id],
		queryFn: () => fetchUpstream(type, id),
		gcTime: 0,
	});

const useSetUpstream = (type) =>
	useMutation({
		mutationFn: (values) => (values.id ? updateUpstream(type, values) : createUpstream(type, values)),
	});

export { useSetUpstream, useUpstream };
