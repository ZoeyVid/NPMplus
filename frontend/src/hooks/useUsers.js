import { useQuery } from "@tanstack/react-query";
import { getUsers } from "src/api/backend";

const usersTableQuery = {
	queryKey: ["users", "table"],
	queryFn: () => getUsers(),
};

const useUsersTable = () => useQuery(usersTableQuery);

export { usersTableQuery, useUsersTable };
