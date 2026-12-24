import { useQuery } from "@tanstack/react-query";
import { getHealth } from "src/api/backend";

const fetchHealth = () => getHealth();

const useHealth = () =>
	useQuery({
		queryKey: ["health"],
		queryFn: fetchHealth,
		retry: 5,
		refetchInterval: 15 * 1000,
	});

export { useHealth };
