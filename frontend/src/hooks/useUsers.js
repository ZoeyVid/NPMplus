import { useQuery } from "@tanstack/react-query";
import { getUsers } from "src/api/backend";

const fetchUsers = (expand) => getUsers(expand);

const useUsers = (expand) =>
	useQuery({
		queryKey: ["users", { expand }],
		queryFn: () => fetchUsers(expand),
	});

export { useUsers };
