import { useMutation, useQuery } from "@tanstack/react-query";
import { getSetting, updateSetting } from "src/api/backend";

const fetchSetting = (id) => getSetting(id);

const useSetting = (id) =>
	useQuery({
		queryKey: ["setting", id],
		queryFn: () => fetchSetting(id),
	});

const useSetSetting = () =>
	useMutation({
		mutationFn: (values) => updateSetting(values),
	});

export { useSetSetting, useSetting };
