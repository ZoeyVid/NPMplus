import * as api from "./base";

export async function createUpstream(type, item) {
	return await api.post({
		url: `/nginx/${type}-upstreams`,
		data: item,
	});
}
