import { useLocation } from "react-router";
import { Alert } from "src/components";
import { useUser } from "src/hooks";
import { intl, T } from "src/locale";

const trailingSlash = /\/$/u;
const settingsTab = /^\/admin\/settings\/.+/u;

const titles = {
	"/": "dashboard",
	"/nginx/certificates": "certificates",
	"/nginx/access-lists": "access-lists",
	"/admin/audit-log": "auditlogs",
	"/admin/settings": "settings",
	"/admin/users": "users",
	"/nginx/proxy-hosts": "proxy-hosts",
	"/nginx/redirection-hosts": "redirection-hosts",
	"/nginx/dead-hosts": "dead-hosts",
	"/nginx/streams": "streams",
	"/nginx/proxy-upstreams": "proxy-upstreams",
	"/nginx/stream-upstreams": "stream-upstreams",
	"/swagger": "API",
};

export function SiteContainer({ children }) {
	const { pathname } = useLocation();
	const { data: user } = useUser("me");
	const title =
		titles[pathname.replace(trailingSlash, "").replace(settingsTab, "/admin/settings") || "/"] ?? "notfound.title";

	return (
		<main tabIndex={-1} className="container-xl flex-fill py-3 min-w-0 overflow-x-auto">
			<title>{`NPMplus – ${title in intl.messages ? intl.formatMessage({ id: title }) : title}`}</title>
			{user?.http3WithoutBpf && (
				<Alert variant="warning">
					<T id="http3-without-bpf" />
				</Alert>
			)}
			{children}
		</main>
	);
}
