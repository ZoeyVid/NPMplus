import { lazy, Suspense } from "react";
import { BrowserRouter, Route, Routes } from "react-router";
import {
	ErrorNotFound,
	LoadingPage,
	Page,
	PrefetchTables,
	SiteContainer,
	SiteFooter,
	SiteHeader,
	SiteMenu,
	Unhealthy,
} from "src/components";
import { useAuthState } from "src/context";
import { useHealth } from "src/hooks";
import Access from "src/pages/Access";
import AuditLog from "src/pages/AuditLog";
import Certificates from "src/pages/Certificates";
import Dashboard from "src/pages/Dashboard";
import Login from "src/pages/Login";
import DeadHosts from "src/pages/Nginx/DeadHosts";
import ProxyHosts from "src/pages/Nginx/ProxyHosts";
import RedirectionHosts from "src/pages/Nginx/RedirectionHosts";
import Streams from "src/pages/Nginx/Streams";
import Upstreams from "src/pages/Nginx/Upstreams";
import Settings from "src/pages/Settings";
import Setup from "src/pages/Setup";
import Users from "src/pages/Users";

const Swagger = lazy(() => import("src/pages/Swagger"));

function Router() {
	const health = useHealth();
	const { authenticated } = useAuthState();

	if (!health.isFetched) {
		return <LoadingPage withTitle />;
	}

	if (health.isError || health.data?.status !== "OK") {
		return <Unhealthy />;
	}

	if (!health.data?.setup) {
		return <Setup />;
	}

	if (!authenticated) {
		return <Login />;
	}

	return (
		<BrowserRouter>
			<PrefetchTables />
			<Page>
				<div>
					<SiteHeader />
					<SiteMenu />
				</div>
				<SiteContainer>
					<Suspense fallback={<LoadingPage noLogo />}>
						<Routes>
							<Route path="/" element={<Dashboard />} />
							<Route path="/nginx/proxy-hosts" element={<ProxyHosts />} />
							<Route path="/nginx/redirection-hosts" element={<RedirectionHosts />} />
							<Route path="/nginx/dead-hosts" element={<DeadHosts />} />
							<Route path="/nginx/streams" element={<Streams />} />
							<Route path="/nginx/proxy-upstreams" element={<Upstreams key="proxy" type="proxy" />} />
							<Route path="/nginx/stream-upstreams" element={<Upstreams key="stream" type="stream" />} />
							<Route path="/nginx/access-lists" element={<Access />} />
							<Route path="/nginx/certificates" element={<Certificates />} />
							<Route path="/admin/settings/:tab?" element={<Settings />} />
							<Route path="/admin/users" element={<Users />} />
							<Route path="/admin/audit-log" element={<AuditLog />} />
							<Route path="/swagger" element={<Swagger />} />
							<Route path="*" element={<ErrorNotFound />} />
						</Routes>
					</Suspense>
				</SiteContainer>
				<SiteFooter />
			</Page>
		</BrowserRouter>
	);
}

export default Router;
