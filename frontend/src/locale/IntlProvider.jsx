import { createIntl } from "react-intl";
import localeList from "translations/lang-list.json" with { type: "json" };

const localeOptions = ["en", ...Object.keys(localeList).filter((locale) => locale !== "en" && !localeList[locale].rtl)];

const storedLocale = window.localStorage.getItem("locale");
const currentLocale = localeOptions.includes(storedLocale) ? storedLocale : "en";

document.documentElement.lang = currentLocale;

// Load only the messages this user needs: English is the always-present
// fallback, plus the active locale. Every other locale becomes an on-demand
// chunk fetched only when changeLocale() reloads into it, so startup no longer
// pulls in all 27 translation files (the eager glob produced a ~512 kB chunk).
const enMessages = (await import("../../translations/ui/en.json")).default;
const activeMessages =
	currentLocale === "en" ? {} : (await import(`../../translations/ui/${currentLocale}.json`)).default;

const intl = createIntl({
	locale: currentLocale,
	messages: {
		...enMessages,
		...Object.fromEntries(Object.entries(activeMessages).filter(([, value]) => value)),
	},
});

const changeLocale = (lang) => {
	window.localStorage.setItem("locale", lang);
	location.reload();
};

// This is a translation component that wraps the translation in a span with a data
// attribute so devs can inspect the element to see the translation ID
const T = ({ id, data, tData }) => {
	const translatedData = {};
	if (tData) {
		// iterate over tData and translate each value
		for (const [key, value] of Object.entries(tData)) {
			translatedData[key] = intl.formatMessage({ id: value });
		}
	}
	return (
		<span data-translation-id={id}>
			{intl.formatMessage(
				{ id },
				{
					...data,
					...translatedData,
				},
			)}
		</span>
	);
};

export { changeLocale, currentLocale, intl, localeOptions, T };
