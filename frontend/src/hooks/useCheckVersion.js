import { useQuery } from "@tanstack/react-query";
import { checkVersion } from "src/api/backend";

const fetchVersion = () => checkVersion();

const useCheckVersion = () =>
	useQuery({
		queryKey: ["version-check"],
		queryFn: fetchVersion,
	});

export { useCheckVersion };
