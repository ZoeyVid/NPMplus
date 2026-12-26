import { useQuery } from "@tanstack/react-query";
import { getMfaStatus } from "src/api/backend";

const useMfaStatus = (userId) =>
	useQuery({
		queryKey: ["mfa-status", userId],
		queryFn: () => getMfaStatus(userId),
		gcTime: 0,
	});

export { useMfaStatus };
