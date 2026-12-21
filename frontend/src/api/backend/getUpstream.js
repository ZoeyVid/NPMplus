import * as api from "./base";

export async function getUpstream(type, id, expand, params = {}) {
	return await api.get({
		url: `/nginx/${type}-upstreams/${id}`,
		params: {
			expand: expand?.join(","),
			...params,
		},
	});
}
