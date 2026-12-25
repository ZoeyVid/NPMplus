import { useQuery } from "@tanstack/react-query";
import { checkVersion } from "src/api/backend";

const useCheckVersion = () =>
	useQuery({
		queryKey: ["version-check"],
		queryFn: () => checkVersion(),
	});

export { useCheckVersion };
