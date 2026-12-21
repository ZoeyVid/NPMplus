import { HasPermission } from "src/components";
import TableWrapper from "./TableWrapper";

const ProxyHosts = () => (
	<HasPermission section="proxyHosts" permission="view" pageLoading loadingNoLogo>
		<TableWrapper />
	</HasPermission>
);

export default ProxyHosts;
