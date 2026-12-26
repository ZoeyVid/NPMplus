import { IconLock, IconLockOpen2, IconRoute, IconUserShield } from "@tabler/icons-react";
import { Popover } from "src/components";
import { useUser } from "src/hooks";
import { intl, T } from "src/locale";
import { showAccessListModal } from "src/modals";
import { hasPermission } from "src/modules/Permissions";

const AccessLine = ({ icon: Icon, title, children }) => (
	<div className="d-flex align-items-center gap-2 text-nowrap" title={title}>
		<Icon size={16} className="text-secondary flex-shrink-0" />
		{children}
	</div>
);

const canOpen = (accessList, user) =>
	hasPermission("accessLists", "view", user?.permissions, user?.npmplusIsAdmin) &&
	(user.npmplusIsAdmin || user.permissions.visibility === "all" || accessList.ownerUserId === user.id);

const differsFromHost = (location, access, authRequest) => {
	if (!location.enabled) return false;
	if (location.npmplusAccessListType === "custom") return true;
	if (location.npmplusAccessListType === "public" && access.length > 0) return true;
	return !["global", authRequest].includes(location.npmplusAuthRequest);
};

export function AccessListFormatter({ access, authRequest, locations }) {
	const { data: user } = useUser("me");
	const differingCount = locations.filter((location) => differsFromHost(location, access, authRequest)).length;

	return (
		<>
			{access.length === 1 && (
				<AccessLine icon={IconLock}>
					{canOpen(access[0], user) ? (
						<button
							type="button"
							className="p-0 border-0 btn-link text-start text-wrap"
							onClick={() => showAccessListModal(access[0].id)}
						>
							{access[0].name}
						</button>
					) : (
						<span className="text-wrap">{access[0].name}</span>
					)}
				</AccessLine>
			)}
			{access.length > 1 && (
				<AccessLine icon={IconLock}>
					<Popover
						placement="bottom"
						content={
							<>
								<strong>
									<T id="access-lists" />
								</strong>
								{access.map(({ id, name }) => (
									<div key={id} className="ms-1">
										{name}
									</div>
								))}
							</>
						}
					>
						<button type="button" className="p-0 border-0 bg-transparent text-reset text-start">
							<T id="access-list.custom" />
						</button>
					</Popover>
				</AccessLine>
			)}
			{authRequest !== "none" && (
				<AccessLine
					icon={IconUserShield}
					title={`${intl.formatMessage({ id: "host.auth-request" })}: ${authRequest}`}
				>
					{authRequest.replace("-send-basic-auth", "")}
				</AccessLine>
			)}
			{access.length === 0 && authRequest === "none" && (
				<AccessLine icon={IconLockOpen2}>
					<T id="access-list.public" />
				</AccessLine>
			)}
			{differingCount > 0 && (
				<AccessLine icon={IconRoute}>
					<span className="text-secondary small">
						<T id="locations.differ" data={{ count: differingCount }} />
					</span>
				</AccessLine>
			)}
		</>
	);
}
