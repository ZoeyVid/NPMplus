import { useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useEffectEvent, useState } from "react";
import { deleteToken, getToken, refreshToken, revokeSessions, verifyTotp } from "src/api/backend";
import { getCookie } from "src/modules/Cookies";

const AuthContext = createContext(null);

function AuthProvider({ children, tokenRefreshInterval = 15 * 60 * 1000 }) {
	const queryClient = useQueryClient();
	const [authenticated, setAuthenticated] = useState(Date.parse(localStorage.getItem("auth")) - 60000 > Date.now());
	const [totpChallenge, setTotpChallenge] = useState(() => getCookie("__Host-npmplus_oidc_totp_required") === "true");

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

	const refresh = async (reload = true) => {
		try {
			const response = await refreshToken(reload);
			handleTokenUpdate(response);
		} catch {
			// do nothing
		}
	};

	useEffect(() => {
		if (!authenticated) {
			if (totpChallenge) {
				window.cookieStore.delete("__Host-npmplus_oidc_totp_required");
				return;
			}
			void refresh(false);
		}
	});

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
