import * as api from "./base";

export async function getSessions(userId) {
	return await api.get({
		url: `/users/${userId}/sessions`,
	});
}
