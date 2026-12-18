import * as api from "./base";

export async function updateUpstream(type, item) {
	// Remove readonly fields
	const { id, ...data } = item;

	return await api.put({
		url: `/nginx/${type}-upstreams/${id}`,
		data,
	});
}
