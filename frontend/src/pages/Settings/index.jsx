import { HasPermission } from "src/components";
import Layout from "./Layout";

const Settings = () => (
	<HasPermission section="admin" permission="view" pageLoading loadingNoLogo>
		<Layout />
	</HasPermission>
);

export default Settings;
