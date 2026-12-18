import cn from "clsx";
import { useRef } from "react";
import { useUpstreams } from "src/hooks";
import { intl } from "src/locale";
import { upstreamName } from "src/modules/Forward";

const upstreamPattern = /^up_(?<id>\d+)(?<path>\/.*)?$/u;

export function UpstreamHostInput({ type, field, setValue, withPath, enabled = true, ...props }) {
	const { data: upstreams } = useUpstreams(type);
	const focusInput = useRef(false);
	const match = enabled && upstreamPattern.exec(field.value ?? "");

	if (!match) {
		return (
			<>
				<input
					{...props}
					{...field}
					ref={(input) => {
						if (input && focusInput.current) {
							focusInput.current = false;
							input.focus();
							input.setSelectionRange(0, 0);
						}
					}}
					list={enabled ? `${props.id}-upstreams` : undefined}
				/>
				{enabled && (
					<datalist id={`${props.id}-upstreams`}>
						{upstreams?.map((upstream) => (
							<option key={upstream.id} value={`up_${upstream.id}`} label={upstream.name} />
						))}
					</datalist>
				)}
			</>
		);
	}

	const removeUpstream = () => {
		focusInput.current = true;
		setValue(match.groups.path ?? "");
	};

	return (
		<div className="input-group input-group-flat flex-nowrap">
			<span
				className={cn("input-group-text text-body text-start overflow-hidden border-end-0 pe-1", {
					"flex-fill": !withPath,
				})}
			>
				<span className="text-truncate">{upstreamName(`up_${match.groups.id}`, upstreams)}</span>
			</span>
			<span className={cn("input-group-text border-start-0 px-1", { "border-end-0": withPath })}>
				<button
					type="button"
					className="btn-close btn-close-sm"
					title={intl.formatMessage({ id: "action.clear" })}
					disabled={props.disabled}
					onClick={removeUpstream}
				/>
			</span>
			{withPath && (
				<input
					id={props.id}
					type="text"
					className={cn(props.className, "w-25 flex-shrink-0 ps-1")}
					placeholder="/path"
					pattern="(\/\S*)?"
					disabled={props.disabled || upstreams?.every(({ id }) => id !== Number(match.groups.id))}
					name={field.name}
					value={match.groups.path ?? ""}
					onBlur={field.onBlur}
					onKeyDown={(e) => {
						if (e.key === "Backspace" && e.target.selectionEnd === 0) removeUpstream();
					}}
					onChange={(e) => {
						const path = e.target.value;
						setValue(`up_${match.groups.id}${path && !path.startsWith("/") ? "/" : ""}${path}`);
					}}
				/>
			)}
		</div>
	);
}
