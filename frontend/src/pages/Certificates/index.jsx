import { HasPermission } from "src/components";
import TableWrapper from "./TableWrapper";

const Certificates = () => (
	<HasPermission section="certificates" permission="view" pageLoading loadingNoLogo>
		<TableWrapper />
	</HasPermission>
);

export default Certificates;
