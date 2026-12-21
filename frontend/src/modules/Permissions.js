const hasPermission = (section, perm, userPerms, isAdmin) => {
	if (isAdmin) return true;
	if (!userPerms) return false;
	// @ts-expect-error 7053
	return ["manage", perm].includes(userPerms[section] ?? "hidden");
};

export { hasPermission };
