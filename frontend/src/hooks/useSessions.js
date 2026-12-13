import { useQuery } from "@tanstack/react-query";
import { getSessions } from "src/api/backend";

const useSessions = (userId) =>
	useQuery({
		queryKey: ["sessions", userId],
		queryFn: () => getSessions(userId),
	});

export { useSessions };
