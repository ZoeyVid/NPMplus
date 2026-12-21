import * as api from "./base";

export async function deleteUpstream(type, id) {
	return await api.del({
		url: `/nginx/${type}-upstreams/${id}`,
	});
}
