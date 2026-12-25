import { useMutation, useQuery } from "@tanstack/react-query";
import { getSetting, updateSetting } from "src/api/backend";

const useSetting = (id) =>
	useQuery({
		queryKey: ["setting", id],
		queryFn: () => getSetting(id),
		gcTime: 0,
	});

const useSetSetting = () =>
	useMutation({
		mutationFn: (values) => updateSetting(values),
	});

export { useSetSetting, useSetting };
