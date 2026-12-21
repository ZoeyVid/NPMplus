import { HasPermission } from "src/components";
import CrowdsecDashboard from "./Dashboard";

const Crowdsec = () => (
	<HasPermission section="admin" permission="view" pageLoading loadingNoLogo>
		<CrowdsecDashboard />
	</HasPermission>
);

export default Crowdsec;
