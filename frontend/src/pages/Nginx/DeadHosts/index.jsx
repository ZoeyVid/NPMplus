import { HasPermission } from "src/components";
import TableWrapper from "./TableWrapper";

const DeadHosts = () => (
	<HasPermission section="deadHosts" permission="view" pageLoading loadingNoLogo>
		<TableWrapper />
	</HasPermission>
);

export default DeadHosts;
