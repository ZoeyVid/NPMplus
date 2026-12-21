import { IconDevices, IconDevicesX, IconLock, IconLogout, IconShieldLock, IconUser } from "@tabler/icons-react";
import { LocalePicker, NavLink, ThemeSwitcher } from "src/components";
import { useAuthState } from "src/context";
import { useUser } from "src/hooks";
import { intl, T } from "src/locale";
import { showChangePasswordModal, showMfaModal, showSessionsModal, showUserModal } from "src/modals";
import { showError } from "src/notifications";

export function SiteHeader() {
	const { data: currentUser } = useUser("me");
	const role = currentUser?.npmplusIsAdmin ? "role.admin" : "role.standard-user";
	const { logout, logoutEverywhere } = useAuthState();

	return (
		<header className="navbar navbar-expand-lg d-print-none">
			<div className="container-xl">
				<button
					className="navbar-toggler"
					type="button"
					title={intl.formatMessage({ id: "navigation" })}
					data-bs-toggle="collapse"
					data-bs-target="#navbar-menu"
					aria-expanded="false"
				>
					<span className="navbar-toggler-icon" />
				</button>
				<div className="navbar-brand navbar-brand-autodark pe-0 pe-md-3">
					<NavLink to="/">
						<img
							src="/icon.svg"
							width={40}
							height={40}
							className="navbar-brand-image object-fit-cover me-3"
							alt=""
						/>
						NPMplus
					</NavLink>
				</div>
				<div className="navbar-nav flex-row order-md-last">
					<div className="d-none d-md-flex">
						<div className="nav-item">
							<LocalePicker />
						</div>
						<div className="nav-item">
							<ThemeSwitcher />
						</div>
					</div>
					<div className="nav-item d-md-flex">
						<div className="nav-item dropdown">
							<a
								href="/"
								className="nav-link d-flex lh-1"
								aria-label={intl.formatMessage({ id: "user.menu" })}
								data-bs-toggle="dropdown"
							>
								<span
									className="avatar avatar-square avatar-sm"
									title={currentUser?.name}
									style={{
										backgroundImage: `url(${currentUser?.avatar || "/images/default-avatar.jpg"})`,
									}}
								/>

								<div className="d-none d-xl-block ps-2">
									<div>{currentUser?.name}</div>
									<div className="mt-1 small text-secondary">
										<T id={role} />
									</div>
								</div>
							</a>
							<div className="dropdown-menu dropdown-menu-end dropdown-menu-arrow">
								<div className="d-md-none">
									{/* biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents lint/a11y/noNoninteractiveElementInteractions: onClick only stops propagation so clicking the user info does not close the dropdown. */}
									<div
										className="p-2 pb-1 pe-1 d-flex align-items-center"
										onClick={(e) => e.stopPropagation()}
									>
										<div className="ps-2 pe-1 me-auto">
											<div>{currentUser?.name}</div>
											<div className="mt-1 small text-secondary text-nowrap">
												<T id={role} />
											</div>
										</div>
										<div className="d-flex align-items-center">
											<ThemeSwitcher className="me-n2" />
											<LocalePicker menuAlign="end" />
										</div>
									</div>
									<div className="dropdown-divider" />
								</div>
								<a
									href="?"
									className="dropdown-item"
									onClick={(e) => {
										e.preventDefault();
										showUserModal("me");
									}}
								>
									<IconUser width={18} />
									<T id="user.edit-profile" />
								</a>
								<a
									href="?"
									className="dropdown-item"
									onClick={(e) => {
										e.preventDefault();
										showChangePasswordModal("me");
									}}
								>
									<IconLock width={18} />
									<T id="user.change-password" />
								</a>
								<a
									href="?"
									className="dropdown-item"
									onClick={(e) => {
										e.preventDefault();
										showMfaModal("me");
									}}
								>
									<IconShieldLock width={18} />
									<T id="user.mfa" />
								</a>
								<a
									href="?"
									className="dropdown-item"
									onClick={(e) => {
										e.preventDefault();
										showSessionsModal("me");
									}}
								>
									<IconDevices width={18} />
									<T id="user.sessions" />
								</a>
								<div className="dropdown-divider" />
								<a
									href="?"
									className="dropdown-item"
									onClick={async (e) => {
										e.preventDefault();
										try {
											await logout();
										} catch (err) {
											showError(<T id={err.message} />);
										}
									}}
								>
									<IconLogout width={18} />
									<T id="user.logout" />
								</a>
								<a
									href="?"
									className="dropdown-item"
									onClick={async (e) => {
										e.preventDefault();
										try {
											await logoutEverywhere();
										} catch (err) {
											showError(<T id={err.message} />);
										}
									}}
								>
									<IconDevicesX width={18} />
									<T id="user.logout-everywhere" />
								</a>
							</div>
						</div>
					</div>
				</div>
			</div>
		</header>
	);
}
