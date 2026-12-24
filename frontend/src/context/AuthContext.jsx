import { useQueryClient } from "@tanstack/react-query";
import { createContext, use, useContext, useEffect, useEffectEvent, useState } from "react";
import { deleteToken, getToken, refreshToken, revokeSessions, verifyTotp } from "src/api/backend";
import { getCookie } from "src/modules/Cookies";

const AuthContext = createContext(null);

const oidcTotpRequired = getCookie("__Host-npmplus_oidc_totp_required") === "true";
if (oidcTotpRequired) window.cookieStore.delete("__Host-npmplus_oidc_totp_required");

const restoreSession = async () => {
	if (Date.parse(localStorage.getItem("auth")) - 20 * 60 * 1000 > Date.now()) return true;
	if (oidcTotpRequired) return false;
	try {
		const response = await refreshToken(false);
		localStorage.setItem("auth", response.expires);
		return true;
	} catch {
		return Date.parse(localStorage.getItem("auth")) > Date.now();
	}
};

const initialAuthenticated = restoreSession();

function AuthProvider({ children, tokenRefreshInterval = 15 * 60 * 1000 }) {
	const queryClient = useQueryClient();
	const [authenticated, setAuthenticated] = useState(use(initialAuthenticated));
	const [totpChallenge, setTotpChallenge] = useState(oidcTotpRequired);

	const handleTokenUpdate = (response) => {
		localStorage.setItem("auth", response.expires);
		setAuthenticated(true);
		setTotpChallenge(false);
	};

	const login = async (identity, secret) => {
		const response = await getToken(identity, secret);
		if (response.requiresTotp) {
			setTotpChallenge(true);
			return;
		}
		handleTokenUpdate(response);
	};

	const submitTotp = async (data) => {
		const response = await verifyTotp(data);
		handleTokenUpdate(response);
	};

	const logout = async () => {
		await deleteToken();
		localStorage.removeItem("auth");
		setAuthenticated(false);
		queryClient.removeQueries({ predicate: ({ queryKey }) => queryKey[0] !== "health" });
		queryClient.getMutationCache().clear();
	};

	const logoutEverywhere = async () => {
		await revokeSessions("me");
		localStorage.removeItem("auth");
		setAuthenticated(false);
		queryClient.removeQueries({ predicate: ({ queryKey }) => queryKey[0] !== "health" });
		queryClient.getMutationCache().clear();
	};

	const refresh = async () => {
		try {
			const response = await refreshToken(true);
			handleTokenUpdate(response);
		} catch {
			// do nothing
		}
	};

	const onRefreshInterval = useEffectEvent(() => {
		if (authenticated) void refresh();
	});

	useEffect(() => {
		const interval = setInterval(() => onRefreshInterval(), tokenRefreshInterval);
		return () => clearInterval(interval);
	}, [tokenRefreshInterval]);

	const value = {
		authenticated,
		totpChallenge,
		login,
		submitTotp,
		setTotpChallenge,
		logout,
		logoutEverywhere,
	};

	return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

const useAuthState = () => useContext(AuthContext);

export { AuthProvider, useAuthState };
