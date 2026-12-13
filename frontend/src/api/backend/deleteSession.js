import * as api from "./base";

export async function deleteSession(userId, sessionId) {
	return await api.del({
		url: `/users/${userId}/sessions/${sessionId}`,
	});
}
