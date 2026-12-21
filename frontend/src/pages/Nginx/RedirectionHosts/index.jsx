import { HasPermission } from "src/components";
import TableWrapper from "./TableWrapper";

const RedirectionHosts = () => (
	<HasPermission section="redirectionHosts" permission="view" pageLoading loadingNoLogo>
		<TableWrapper />
	</HasPermission>
);

export default RedirectionHosts;
