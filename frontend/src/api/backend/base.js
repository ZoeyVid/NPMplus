import { QueryClient } from "@tanstack/react-query";
import { intl } from "src/locale";
import { camelizeKeys, decamelizeKeys } from "./caseConvert";

export const queryClient = new QueryClient({
	defaultOptions: {
		queries: {
			refetchOnWindowFocus: (query) => query.isStaleByTime(60 * 60 * 1000),
			retry: (failureCount, error) => !error.payload?.error && failureCount < 3,
		},
	},
});

function buildUrl({ url, params = {} }) {
	const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value !== undefined)).toString();
	return `/api${url}${query ? `?${query}` : ""}`;
}

async function processWrite(url, response) {
	if (
		!url.startsWith("/tokens") &&
		![
			"/users/setup",
			"/users/me/sessions",
			"/nginx/certificates/validate",
			"/nginx/certificates/test-http",
		].includes(url)
	) {
		await queryClient.invalidateQueries();
	}
	return processResponse(response);
}

async function processResponse(response, reload = true) {
	let payload = {};
	try {
		payload = await response.json();
	} catch (err) {
		if (response.ok) throw err;
	}
	if (!response.ok) {
		if (response.status === 401) {
			// Force logout user and reload the page if Unauthorized
			localStorage.removeItem("auth");
			if (reload) {
				window.location.reload();
			}
		}
		const error = new Error(payload.error?.message_i18n ?? payload.error?.message ?? `HTTP ${response.status}`);
		error.payload = payload;
		throw error;
	}
	return camelizeKeys(payload);
}

export async function get({ url, params, reload }, abortController) {
	const apiUrl = buildUrl({ url, params });
	const signal = abortController?.signal;
	let response;
	try {
		response = await fetch(apiUrl, { method: "GET", signal });
	} catch (err) {
		throw new Error(intl.formatMessage({ id: "error.network" }), { cause: err });
	}
	return processResponse(response, reload);
}

export async function download({ url, params }, filename) {
	let res;
	try {
		res = await fetch(buildUrl({ url, params }));
	} catch (err) {
		throw new Error(intl.formatMessage({ id: "error.network" }), { cause: err });
	}
	if (!res.ok) await processResponse(res);
	const bl = await res.blob();
	const u = window.URL.createObjectURL(bl);
	const a = document.createElement("a");
	a.href = u;
	a.download = filename;
	a.click();
	window.URL.revokeObjectURL(u);
}

export async function post({ url, params, data }, abortController) {
	const apiUrl = buildUrl({ url, params });

	let headers = {};

	let body;
	// Check if the data is an instance of FormData
	// If data is FormData, let the browser set the Content-Type header
	if (data instanceof FormData) {
		if ((await new Response(data).blob()).size > 1024 * 1024) throw new Error("error.max-upload-size");
		body = data;
	} else {
		// If data is JSON, set the Content-Type header to 'application/json'
		headers = {
			"Content-Type": "application/json",
		};
		body = JSON.stringify(decamelizeKeys(data));
	}

	const signal = abortController?.signal;
	let response;
	try {
		response = await fetch(apiUrl, { method: "POST", headers, body, signal });
	} catch (err) {
		throw new Error(intl.formatMessage({ id: "error.network" }), { cause: err });
	}
	return processWrite(url, response);
}

export async function put({ url, params, data }, abortController) {
	const apiUrl = buildUrl({ url, params });
	const headers = {
		"Content-Type": "application/json",
	};
	const signal = abortController?.signal;
	const body = JSON.stringify(decamelizeKeys(data));
	let response;
	try {
		response = await fetch(apiUrl, { method: "PUT", headers, body, signal });
	} catch (err) {
		throw new Error(intl.formatMessage({ id: "error.network" }), { cause: err });
	}
	return processWrite(url, response);
}

export async function del({ url, params }, abortController) {
	const apiUrl = buildUrl({ url, params });
	const signal = abortController?.signal;
	let response;
	try {
		response = await fetch(apiUrl, { method: "DELETE", signal });
	} catch (err) {
		throw new Error(intl.formatMessage({ id: "error.network" }), { cause: err });
	}
	return processWrite(url, response);
}
