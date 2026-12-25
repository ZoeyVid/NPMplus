import { useQuery } from "@tanstack/react-query";
import { getSessions } from "src/api/backend";

const fetchSessions = (userId) => getSessions(userId);

const useSessions = (userId) =>
	useQuery({
		queryKey: ["sessions", userId],
		queryFn: () => getSessions(userId),
		gcTime: 0,
	});

export { useSessions };
