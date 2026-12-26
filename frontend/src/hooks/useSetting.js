import { useQuery } from "@tanstack/react-query";
import { getSetting } from "src/api/backend";

const useSetting = (id) =>
	useQuery({
		queryKey: ["setting", id],
		queryFn: () => getSetting(id),
		gcTime: 0,
	});

export { useSetting };
