import { lazy, Suspense } from "react";
import { BrowserRouter, Route, Routes } from "react-router";
import {
	ErrorBoundary,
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
import { AccountGate } from "src/components/AccountGate";
import { useAuthState } from "src/context";
import { useHealth } from "src/hooks";

const Setup = lazy(() => import("src/pages/Setup"));
const Login = lazy(() => import("src/pages/Login"));
const Dashboard = lazy(() => import("src/pages/Dashboard"));
const Crowdsec = lazy(() => import("src/pages/Crowdsec"));
const ProxyHosts = lazy(() => import("src/pages/Nginx/ProxyHosts"));
const RedirectionHosts = lazy(() => import("src/pages/Nginx/RedirectionHosts"));
const DeadHosts = lazy(() => import("src/pages/Nginx/DeadHosts"));
const Streams = lazy(() => import("src/pages/Nginx/Streams"));
const Upstreams = lazy(() => import("src/pages/Nginx/Upstreams"));
const Access = lazy(() => import("src/pages/Access"));
const Certificates = lazy(() => import("src/pages/Certificates"));
const Settings = lazy(() => import("src/pages/Settings"));
const Users = lazy(() => import("src/pages/Users"));
const AuditLog = lazy(() => import("src/pages/AuditLog"));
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
		return (
			<ErrorBoundary>
				<Setup />
			</ErrorBoundary>
		);
	}

	if (!authenticated) {
		return (
			<ErrorBoundary>
				<Suspense fallback={<LoadingPage />}>
					<Login />
				</Suspense>
			</ErrorBoundary>
		);
	}

	return (
		<AccountGate>
			<BrowserRouter>
				<PrefetchTables />
				<Page>
					<div>
						<SiteHeader />
						<SiteMenu />
					</div>
					<SiteContainer>
						<ErrorBoundary>
							<Suspense fallback={<LoadingPage noLogo />}>
								<Routes>
									<Route path="/" element={<Dashboard />} />
									<Route path="/nginx/proxy-hosts" element={<ProxyHosts />} />
									<Route path="/nginx/redirection-hosts" element={<RedirectionHosts />} />
									<Route path="/nginx/dead-hosts" element={<DeadHosts />} />
									<Route path="/nginx/streams" element={<Streams />} />
									<Route
										path="/nginx/proxy-upstreams"
										element={<Upstreams key="proxy" type="proxy" />}
									/>
									<Route
										path="/nginx/stream-upstreams"
										element={<Upstreams key="stream" type="stream" />}
									/>
									<Route path="/nginx/access-lists" element={<Access />} />
									<Route path="/nginx/certificates" element={<Certificates />} />
									<Route path="/admin/settings/:tab?" element={<Settings />} />
									<Route path="/admin/users" element={<Users />} />
									<Route path="/admin/audit-log" element={<AuditLog />} />
									<Route path="/crowdsec" element={<Crowdsec />} />
									<Route path="/swagger" element={<Swagger />} />
									<Route path="*" element={<ErrorNotFound />} />
								</Routes>
							</Suspense>
						</ErrorBoundary>
					</SiteContainer>
					<SiteFooter />
				</Page>
			</BrowserRouter>
		</AccountGate>
	);
}

export default Router;
