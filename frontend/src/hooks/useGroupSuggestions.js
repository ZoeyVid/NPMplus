import { useMemo } from "react";

const useGroupSuggestions = (items) =>
	useMemo(
		() =>
			[...new Set((items ?? []).map((item) => item?.npmplusGroup).filter(Boolean))].sort((a, b) =>
				a.localeCompare(b),
			),
		[items],
	);

export { useGroupSuggestions };
