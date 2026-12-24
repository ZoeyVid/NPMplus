import { Loading, Page } from "src/components";
import { intl } from "src/locale";

export function LoadingPage({ label, noLogo, withTitle }) {
	return (
		<Page className="page-center">
			{withTitle && <title>{`NPMplus – ${intl.formatMessage({ id: "loading" })}`}</title>}
			<div className="container-tight py-4">
				<Loading label={label} noLogo={noLogo} />
			</div>
		</Page>
	);
}
