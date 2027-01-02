import { currentLocale, intl } from "./IntlProvider.jsx";

const formatDateTime = (value) =>
	new Intl.DateTimeFormat(currentLocale, {
		dateStyle: "medium",
		timeStyle: "medium",
		hourCycle: new Intl.DateTimeFormat(undefined, { timeStyle: "short" }).resolvedOptions().hourCycle,
	}).format(new Date(value));

const formatRelativeTime = (value) => {
	const seconds = (Date.parse(value) - Date.now()) / 1000;
	const [unit, size] = [
		["day", 86400],
		["hour", 3600],
		["minute", 60],
	].find((entry) => Math.abs(seconds) >= entry[1]) ?? ["second", 1];
	return intl.formatRelativeTime(Math.trunc(seconds / size), unit);
};

export { formatDateTime, formatRelativeTime };
