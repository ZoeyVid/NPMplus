import {
	IconArrowsCross,
	IconBolt,
	IconBoltOff,
	IconDisc,
	IconGavel,
	IconLock,
	IconServer2,
	IconSettings,
	IconShield,
	IconUser,
} from "@tabler/icons-react";
import cn from "clsx";
import { formatDateTime, intl, T } from "src/locale";

const getEventValue = (event) => {
	switch (event.objectType) {
		case "access-list":
		case "proxy-upstream":
		case "stream-upstream":
		case "user":
			return event.meta?.name;
		case "proxy-host":
		case "redirection-host":
		case "dead-host":
			return event.meta?.domainNames?.join(", ");
		case "stream":
			return event.meta?.incomingPort;
		case "certificate":
			return event.meta?.domainNames?.join(", ") || event.meta?.niceName || "N/A";
		case "crowdsec-decision":
			return `Decision #${event.objectId}`;
		case "setting":
			return event.meta?.id;
		default:
			return intl.formatMessage({ id: "auditlog.unknown-type" }, { type: event.objectType });
	}
};

const getColorForAction = (action) => {
	switch (action) {
		case "created":
			return "text-lime";
		case "deleted":
			return "text-red";
		default:
			return "text-blue";
	}
};

const getIcon = (row) => {
	const c = cn(getColorForAction(row.action), "me-1");
	let ico = null;
	switch (row.objectType) {
		case "user":
			ico = <IconUser size={16} className={c} />;
			break;
		case "proxy-host":
			ico = <IconBolt size={16} className={c} />;
			break;
		case "redirection-host":
			ico = <IconArrowsCross size={16} className={c} />;
			break;
		case "dead-host":
			ico = <IconBoltOff size={16} className={c} />;
			break;
		case "stream":
			ico = <IconDisc size={16} className={c} />;
			break;
		case "access-list":
			ico = <IconLock size={16} className={c} />;
			break;
		case "proxy-upstream":
		case "stream-upstream":
			ico = <IconServer2 size={16} className={c} />;
			break;
		case "certificate":
			ico = <IconShield size={16} className={c} />;
			break;
		case "crowdsec-decision":
			ico = <IconGavel size={16} className={c} />;
			break;
		case "setting":
			ico = <IconSettings size={16} className={c} />;
			break;
		default:
			break;
	}

	return ico;
};

export function EventFormatter({ row }) {
	return (
		<div className="flex-fill">
			<div className="font-weight-medium">
				{getIcon(row)}
				<T id={`object.event.${row.action}`} tData={{ object: row.objectType }} />
				&nbsp; &mdash; <span className="badge">{getEventValue(row)}</span>
			</div>
			<div className="text-secondary mt-1">{formatDateTime(row.createdOn)}</div>
		</div>
	);
}
