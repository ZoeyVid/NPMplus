// The CrowdSec dashboard's hosts tab surfaces the per-host AppSec switch that
// already lives in the proxy-host and location editors as a first-class
// control. A host is challenge-exempt only when its AppSec-disable flag is
// explicitly true; the wire column npmplus_disable_crowdsec_appsec arrives
// camelized (npmplusDisableCrowdsecAppsec) from the API layer in transit.
//
// This module is pure logic with no runtime imports, so the pure node:test
// suite (which type-strips and loads it under bare node) can exercise the
// wire→camel contract and the update-payload mapping without pulling React or
// the API client into the graph.

export type HostChallengeState = "protected" | "exempt";

export interface HostAppsecFields {
	id?: number;
	npmplusDisableCrowdsecAppsec?: boolean | null;
}

// Derive the challenge state the hosts tab shows for a proxy host. Fail toward
// protecting: only an explicit true exempts a host from the bot challenge.
export const hostChallengeState = (host: HostAppsecFields): HostChallengeState =>
	host.npmplusDisableCrowdsecAppsec === true ? "exempt" : "protected";

// --- proxy-host update payload ---------------------------------------------
//
// The proxy-host PUT is not partial-safe. internalProxyHost.update() runs
// cleanForwardOptions (throws without forward_host for a non-empty scheme) and
// replaceLocationsAndAccessLists (deletes then re-inserts locations and access
// lists from the body), and the request schema is additionalProperties:false —
// so the body may carry only the editable fields, and it must carry them whole.
// hostToUpdatePayload mirrors ProxyHostModal's initialValues+onSubmit mapping
// exactly, so flipping the AppSec flag re-sends the host unchanged but that one
// field. updateProxyHost strips the id for URL routing before the PUT.

export interface HostAccessListRef {
	id: number;
}

export interface HostLocationInput {
	id?: number;
	proxyHostId?: number;
	path?: string;
	forwardScheme?: string;
	forwardHost?: string;
	forwardPort?: number | null;
	npmplusAccessListType?: string;
	accessLists?: HostAccessListRef[];
	enabled?: boolean;
}

export interface ProxyHostInput {
	id: number;
	domainNames?: string[];
	forwardScheme?: string;
	forwardHost?: string;
	forwardPort?: number | null;
	accessLists?: HostAccessListRef[];
	npmplusAccessListType?: string;
	locations?: HostLocationInput[];
	certificateId?: number | null;
	sslForced?: boolean;
	npmplusHttp3Support?: boolean;
	hstsEnabled?: boolean;
	hstsSubdomains?: boolean;
	advancedConfig?: string;
	npmplusLocationConfig?: string;
	npmplusGroup?: string;
	npmplusNotes?: string;
	npmplusMtlsCertificateId?: number | null;
	npmplusMtlsVerifyClientOptional?: boolean;
	npmplusMtlsBypassAuthRequest?: boolean;
	npmplusNoindex?: boolean;
	npmplusDisableCrowdsecAppsec?: boolean | null;
	npmplusProxyResponseBuffering?: string;
	npmplusDisableProxyRequestBuffering?: boolean;
	npmplusUpstreamCompression?: boolean;
	npmplusFancyindex?: boolean;
	npmplusXFrameOptions?: string;
	npmplusAuthRequest?: string;
	npmplusAuthRequestUpstream?: string;
}

export interface HostUpdateOverrides {
	npmplusDisableCrowdsecAppsec?: boolean;
}

// Field defaults mirroring createUiLocation in
// src/components/Form/LocationsFields.jsx. Inlined rather than imported so this
// module stays pure — importing the .jsx would drag React into the test graph.
const locationDefaults = () => ({
	enabled: true,
	path: "",
	locationType: "",
	npmplusLocationConfig: "",
	forwardScheme: "http",
	forwardHost: "",
	forwardPort: "",
	npmplusNoindex: false,
	npmplusDisableCrowdsecAppsec: false,
	npmplusProxyResponseBuffering: "on_auto",
	npmplusDisableProxyRequestBuffering: false,
	npmplusUpstreamCompression: false,
	npmplusFancyindex: false,
	npmplusXFrameOptions: "SAMEORIGIN",
	npmplusAuthRequest: "global",
	npmplusAuthRequestUpstream: "",
	npmplusAccessListType: "global",
});

// One API location -> the object replaceLocationsAndAccessLists re-inserts: the
// location's own fields over the createUiLocation defaults, with id/proxyHostId/
// accessLists dropped and the access-list ids re-derived from the relation and
// gated on the location's own list type, exactly as the modal's onSubmit does.
const toPayloadLocation = (loc: HostLocationInput) => {
	const { id: _id, proxyHostId: _proxyHostId, accessLists, ...rest } = loc;
	const accessListIds = (accessLists ?? []).map((a) => a.id);
	const accessListType = loc.npmplusAccessListType ?? "global";
	return {
		...locationDefaults(),
		...rest,
		forwardPort: rest.forwardPort || null,
		npmplusAccessListType: accessListType,
		npmplusAccessListIds: accessListType === "custom" ? accessListIds : [],
	};
};

// Build the full PUT /nginx/proxy-hosts/:id body for `host` with `overrides`
// applied last. `id` rides along for updateProxyHost's routing (it strips the id
// from the body before the schema-validated PUT); every editable field is
// re-sent at its current value so the backend patches nothing but the override.
export const hostToUpdatePayload = (host: ProxyHostInput, overrides: HostUpdateOverrides = {}) => ({
	id: host.id,
	domainNames: host.domainNames,
	forwardScheme: host.forwardScheme,
	forwardHost: host.forwardHost,
	forwardPort: host.forwardPort || null,
	npmplusAccessListIds: host.npmplusAccessListType === "public" ? [] : (host.accessLists ?? []).map((a) => a.id),
	npmplusAccessListType: host.npmplusAccessListType,
	locations: (host.locations ?? []).filter((loc) => (loc.path ?? "").trim()).map(toPayloadLocation),
	certificateId: host.certificateId,
	sslForced: host.sslForced,
	npmplusHttp3Support: host.npmplusHttp3Support,
	hstsEnabled: host.hstsEnabled,
	hstsSubdomains: host.hstsSubdomains,
	advancedConfig: host.advancedConfig,
	npmplusLocationConfig: host.npmplusLocationConfig,
	npmplusGroup: host.npmplusGroup,
	npmplusNotes: host.npmplusNotes,
	npmplusMtlsCertificateId: host.npmplusMtlsCertificateId,
	npmplusMtlsVerifyClientOptional: host.npmplusMtlsVerifyClientOptional,
	npmplusMtlsBypassAuthRequest: host.npmplusMtlsBypassAuthRequest,
	npmplusNoindex: host.npmplusNoindex,
	npmplusDisableCrowdsecAppsec: host.npmplusDisableCrowdsecAppsec,
	npmplusProxyResponseBuffering: host.npmplusProxyResponseBuffering,
	npmplusDisableProxyRequestBuffering: host.npmplusDisableProxyRequestBuffering,
	npmplusUpstreamCompression: host.npmplusUpstreamCompression,
	npmplusFancyindex: host.npmplusFancyindex,
	npmplusXFrameOptions: host.npmplusXFrameOptions,
	npmplusAuthRequest: host.npmplusAuthRequest,
	npmplusAuthRequestUpstream: host.npmplusAuthRequestUpstream,
	...overrides,
});

// The proxy-host update that flips a host's challenge flag: the full payload
// with npmplusDisableCrowdsecAppsec toggled. Fail toward protecting — only an
// explicit true is exempt, so false/null/absent all flip to true (protected).
export const appsecToggleUpdate = (host: ProxyHostInput) =>
	hostToUpdatePayload(host, {
		npmplusDisableCrowdsecAppsec: host.npmplusDisableCrowdsecAppsec !== true,
	});
