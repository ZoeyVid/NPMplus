import internalAccessList from "./access-list.js";
import internalCertificate from "./certificate.js";
import internalDeadHost from "./dead-host.js";
import internalProxyHost from "./proxy-host.js";
import internalRedirectionHost from "./redirection-host.js";
import internalStream from "./stream.js";
import { internalProxyUpstream, internalStreamUpstream } from "./upstream.js";

const internalReport = {
	/**
	 * @param  {Access}   access
	 * @return {Promise}
	 */
	getHostsReport: async (access) => ({
		proxy: await internalProxyHost.getCount(access),
		redirection: await internalRedirectionHost.getCount(access),
		stream: await internalStream.getCount(access),
		proxy_upstream: await internalProxyUpstream.getCount(access),
		stream_upstream: await internalStreamUpstream.getCount(access),
		dead: await internalDeadHost.getCount(access),
		access_list: await internalAccessList.getCount(access.token.getUserId(1), access.visibility),
		certificate: await internalCertificate.getCount(access.token.getUserId(1), access.visibility),
	}),
};

export default internalReport;
