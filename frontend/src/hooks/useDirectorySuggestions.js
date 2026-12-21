import { useMemo } from "react";

const useDirectorySuggestions = (items) =>
	useMemo(
		() =>
			[...new Set((items ?? []).map((item) => item?.npmplusDirectory).filter(Boolean))].sort((a, b) =>
				a.localeCompare(b),
			),
		[items],
	);

export { useDirectorySuggestions };
