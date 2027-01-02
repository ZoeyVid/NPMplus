import * as api from "./base";

export async function updateCertificate(item) {
	// Remove readonly fields
	const { id, ...data } = item;

	return await api.put({
		url: `/nginx/certificates/${id}`,
		data,
	});
}
