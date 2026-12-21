import { HasPermission } from "src/components";
import TableWrapper from "./TableWrapper";

const Users = () => (
	<HasPermission section="admin" permission="view" pageLoading loadingNoLogo>
		<TableWrapper />
	</HasPermission>
);

export default Users;
