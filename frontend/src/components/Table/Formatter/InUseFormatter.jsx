import { Popover, TrueFalseFormatter } from "src/components";
import { T } from "src/locale";

const getSection = (title, items) => {
	if (items.length === 0) {
		return null;
	}
	return (
		<div>
			<div>
				<strong>
					<T id={title} />
				</strong>
			</div>
			{items.map((host) => (
				<div key={host.id} className="ms-1">
					{host.domainNames.join(", ")}
				</div>
			))}
		</div>
	);
};

const getSectionStream = (items) => {
	if (items.length === 0) {
		return null;
	}
	return (
		<div>
			<div>
				<strong>
					<T id="streams" />
				</strong>
			</div>
			{items.map((stream) => (
				<div key={stream.id} className="ms-1">
					{stream.incomingPort}
					{stream.npmplusName && <> &ndash; {stream.npmplusName}</>}
				</div>
			))}
		</div>
	);
};

export function InUseFormatter({ proxyHosts = [], redirectionHosts = [], deadHosts = [], streams = [], isDefault }) {
	const totalCount = proxyHosts.length + redirectionHosts.length + deadHosts.length + streams.length;
	if (totalCount === 0 && !isDefault) {
		return <TrueFalseFormatter value={false} falseLabel="certificate.not-in-use" />;
	}

	const popover = (
		<div className="d-flex flex-column gap-2">
			{isDefault && (
				<div>
					<strong>
						<T id="settings.default-site" />
					</strong>
				</div>
			)}
			{getSection("proxy-hosts", proxyHosts)}
			{getSection("redirection-hosts", redirectionHosts)}
			{getSection("dead-hosts", deadHosts)}
			{getSectionStream(streams)}
		</div>
	);

	return (
		<Popover placement="bottom" content={popover}>
			<button type="button" className="p-0 border-0 bg-transparent">
				<TrueFalseFormatter value trueLabel="certificate.in-use" />
			</button>
		</Popover>
	);
}
