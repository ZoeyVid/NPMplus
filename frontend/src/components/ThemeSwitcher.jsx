import { IconMoon, IconSun } from "@tabler/icons-react";
import { useThemeState } from "src/context";
import { intl } from "src/locale";

function ThemeSwitcher() {
	const { theme, setTheme } = useThemeState();
	const dark = theme === "dark";

	return (
		<div className="d-print-none d-inline-block">
			<button
				type="button"
				className="btn btn-sm btn-ghost px-2"
				title={intl.formatMessage({ id: dark ? "user.switch-light" : "user.switch-dark" })}
				aria-label={intl.formatMessage({ id: dark ? "user.switch-light" : "user.switch-dark" })}
				onClick={() => setTheme(dark ? "light" : "dark")}
			>
				{dark ? <IconSun width={24} /> : <IconMoon width={24} />}
			</button>
		</div>
	);
}

export { ThemeSwitcher };
