import * as api from "./base";

export async function getUpstreams(type, expand, params = {}) {
	return await api.get({
		url: `/nginx/${type}-upstreams`,
		params: {
			expand: expand?.join(","),
			...params,
		},
	});
}
