import {
	IconAdjustments,
	IconArrowsCross,
	IconBolt,
	IconBoltOff,
	IconChartBar,
	IconDisc,
	IconExternalLink,
	IconGavel,
	IconHistory,
	IconLock,
	IconServer2,
	IconSettings,
	IconShield,
	IconUsers,
} from "@tabler/icons-react";
import cn from "clsx";
import React from "react";
import { useLocation } from "react-router";
import { NavLink } from "src/components";
import { useUser } from "src/hooks";
import { T } from "src/locale";
import { hasPermission } from "src/modules/Permissions";

const goaccess = {
	href: "/goaccess",
	icon: IconChartBar,
	label: "GoAccess",
	goaccess: true,
};

const menuGroups = [
	[
		{
			to: "/nginx/proxy-hosts",
			icon: IconBolt,
			label: "proxy-hosts",
			permissionSection: "proxyHosts",
			permission: "view",
			items: [
				{
					to: "/nginx/proxy-upstreams",
					icon: IconServer2,
					label: "upstreams",
					permissionSection: "npmplusProxyUpstreams",
					permission: "view",
				},
				{
					to: "/nginx/access-lists",
					icon: IconLock,
					label: "access-lists",
					permissionSection: "accessLists",
					permission: "view",
				},
			],
		},
		{
			to: "/nginx/redirection-hosts",
			icon: IconArrowsCross,
			label: "redirection-hosts",
			permissionSection: "redirectionHosts",
			permission: "view",
		},
		{
			to: "/nginx/dead-hosts",
			icon: IconBoltOff,
			label: "dead-hosts",
			permissionSection: "deadHosts",
			permission: "view",
		},
		{
			to: "/nginx/streams",
			icon: IconDisc,
			label: "streams",
			permissionSection: "streams",
			permission: "view",
			items: [
				{
					to: "/nginx/stream-upstreams",
					icon: IconServer2,
					label: "upstreams",
					permissionSection: "npmplusStreamUpstreams",
					permission: "view",
				},
			],
		},
	],
	[
		{
			to: "/nginx/certificates",
			icon: IconShield,
			label: "certificates",
			permissionSection: "certificates",
			permission: "view",
		},
	],
	[
		{
			to: "/crowdsec",
			icon: IconGavel,
			label: "crowdsec",
			permissionSection: "admin",
		},
		{
			icon: IconSettings,
			label: "administration",
			permissionSection: "admin",
			items: [
				{
					to: "/admin/settings",
					icon: IconAdjustments,
					label: "settings",
				},
				{
					to: "/admin/users",
					icon: IconUsers,
					label: "users",
				},
				{
					to: "/admin/audit-log",
					icon: IconHistory,
					label: "auditlogs",
				},
				{ ...goaccess, className: "d-none d-lg-block d-xl-none" },
			],
		},
		{ ...goaccess, className: "d-lg-none d-xl-flex" },
	],
];

const canView = (item, user) => {
	if (item.goaccess) return user?.goaccess;
	return hasPermission(item.permissionSection, item.permission, user?.permissions, user?.npmplusIsAdmin);
};

const getMenuItem = (item, onClick, pathname, user) => {
	const items = item.items?.filter((subitem) => canView(subitem, user));
	if (items?.length) {
		return getMenuDropown({ ...item, to: canView(item, user) ? item.to : undefined, items }, onClick, pathname);
	}

	return (
		<li
			key={`item-${item.label}`}
			className={cn("nav-item", item.className, { active: item.to && pathname.startsWith(item.to) })}
		>
			<NavLink to={item.to} href={item.href} onClick={onClick}>
				<span className="nav-link-icon d-block">
					{React.createElement(item.icon, { height: 24, width: 24 })}
				</span>
				<span className="nav-link-title d-flex align-items-center gap-1">
					{item.href ? item.label : <T id={item.label} />}
					{item.href && <IconExternalLink height={16} width={16} />}
				</span>
			</NavLink>
		</li>
	);
};

const getMenuDropown = (item, onClick, pathname) => {
	const title = (
		<>
			<span className="nav-link-icon d-block">{React.createElement(item.icon, { height: 24, width: 24 })}</span>
			<span className="nav-link-title">
				<T id={item.label} />
			</span>
		</>
	);

	return (
		<li
			key={`item-${item.label}`}
			className={cn("nav-item dropdown", {
				"flex-row flex-wrap flex-lg-nowrap justify-content-start": item.to,
				active:
					(item.to && pathname.startsWith(item.to)) ||
					item.items.some((subitem) => pathname.startsWith(subitem.to)),
			})}
		>
			{item.to && (
				<>
					<NavLink to={item.to} onClick={onClick}>
						{title}
					</NavLink>
					<button type="button" className="nav-link dropdown-toggle" data-bs-toggle="dropdown" />
					<div className="w-100 d-lg-none" />
				</>
			)}
			{!item.to && (
				<button type="button" className="nav-link dropdown-toggle" data-bs-toggle="dropdown">
					{title}
				</button>
			)}
			<div className="dropdown-menu">
				{item.items.map((subitem, idx) => (
					<div key={`${idx}-${subitem.to}`} className={subitem.className}>
						<NavLink
							to={subitem.to}
							href={subitem.href}
							isDropdownItem
							active={pathname.startsWith(subitem.to)}
							onClick={onClick}
						>
							{React.createElement(subitem.icon, { width: 18 })}
							{subitem.href ? subitem.label : <T id={subitem.label} />}
							{subitem.href && <IconExternalLink height={16} width={16} />}
						</NavLink>
					</div>
				))}
			</div>
		</li>
	);
};

export function SiteMenu() {
	const { data: user } = useUser("me");
	const { pathname } = useLocation();

	const closeMenu = () => {
		const navbarToggler = document.querySelector(".navbar-toggler");
		const navbarMenu = document.querySelector("#navbar-menu");
		if (navbarToggler && navbarMenu?.classList.contains("show")) navbarToggler.click();
	};

	return (
		<nav className="navbar-expand-lg">
			<div className="collapse navbar-collapse" id="navbar-menu">
				<div className="navbar">
					<div className="container-xl">
						<div className="row g-0 flex-column flex-md-row flex-fill align-items-center">
							<div className="col">
								<ul className="navbar-nav">
									{menuGroups
										.map((group) =>
											group.filter(
												(item) =>
													canView(item, user) ||
													item.items?.some((subitem) => canView(subitem, user)),
											),
										)
										.filter((group) => group.length)
										.map((group, idx) => (
											<React.Fragment key={group[0].label}>
												{idx > 0 && (
													<li className="d-none d-lg-flex">
														<div className="vr h-50 my-auto" />
													</li>
												)}
												{group.map((item) => getMenuItem(item, closeMenu, pathname, user))}
											</React.Fragment>
										))}
								</ul>
							</div>
						</div>
					</div>
				</div>
			</div>
		</nav>
	);
}
