import { useQuery } from "@tanstack/react-query";
import { getSessions } from "src/api/backend";

const fetchSessions = (userId) => getSessions(userId);

const useSessions = (userId) =>
	useQuery({
		queryKey: ["sessions", userId],
		queryFn: () => fetchSessions(userId),
	});

export { useSessions };
