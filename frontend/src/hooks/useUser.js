import { useMutation, useQuery } from "@tanstack/react-query";
import { createUser, getUser, updateUser } from "src/api/backend";

const fetchUser = (id) => {
	if (id === "new") {
		return Promise.resolve({
			id: 0,
			createdOn: "",
			modifiedOn: "",
			isDisabled: false,
			email: "",
			name: "",
			npmplusIsAdmin: false,
			avatar: "",
		});
	}
	return getUser(id, ["permissions"]);
};

const useUser = (id, scope) =>
	useQuery({
		queryKey: ["user", id, scope],
		queryFn: () => fetchUser(id),
		gcTime: 0,
	});

const useSetUser = () =>
	useMutation({
		mutationFn: (values) => (values.id ? updateUser(values) : createUser(values)),
	});

export { useSetUser, useUser };
