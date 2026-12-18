import { HasPermission } from "src/components";
import TableWrapper from "./TableWrapper";

const Upstreams = ({ type }) => (
	<HasPermission
		section={type === "proxy" ? "npmplusProxyUpstreams" : "npmplusStreamUpstreams"}
		permission="view"
		pageLoading
		loadingNoLogo
	>
		<TableWrapper type={type} />
	</HasPermission>
);

export default Upstreams;
