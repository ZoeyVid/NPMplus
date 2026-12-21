import { HasPermission } from "src/components";
import TableWrapper from "./TableWrapper";

const Streams = () => (
	<HasPermission section="streams" permission="view" pageLoading loadingNoLogo>
		<TableWrapper />
	</HasPermission>
);

export default Streams;
