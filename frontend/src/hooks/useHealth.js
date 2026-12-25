import { useQuery } from "@tanstack/react-query";
import { getHealth } from "src/api/backend";

const useHealth = () =>
	useQuery({
		queryKey: ["health"],
		queryFn: () => getHealth(),
		retry: 5,
		refetchInterval: 15 * 1000,
	});

export { useHealth };
