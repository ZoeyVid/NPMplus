import { HasPermission } from "src/components";
import TableWrapper from "./TableWrapper";

const Access = () => (
	<HasPermission section="accessLists" permission="view" pageLoading loadingNoLogo>
		<TableWrapper />
	</HasPermission>
);

export default Access;
