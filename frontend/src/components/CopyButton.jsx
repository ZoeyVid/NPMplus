import { IconCheck, IconCopy } from "@tabler/icons-react";
import cn from "clsx";
import { useEffect, useState } from "react";
import { intl } from "src/locale";

export function CopyButton({ text, autoFocus, className }) {
	const [copied, setCopied] = useState(false);

	useEffect(() => {
		if (!copied) return;
		const timeout = setTimeout(() => setCopied(false), 2000);
		return () => clearTimeout(timeout);
	}, [copied]);

	return (
		<button
			type="button"
			title={intl.formatMessage({ id: "action.copy" })}
			className={className ?? "p-0 border-0 bg-transparent text-secondary d-flex align-items-center"}
			onClick={async () => {
				await navigator.clipboard.writeText(text);
				setCopied(true);
			}}
			autoFocus={autoFocus}
		>
			<span
				className={cn("switch-icon switch-icon-flip", copied && "active")}
				style={{ "--tblr-switch-icon-size": "18px", "--tblr-switch-icon-min-size": "18px" }}
			>
				<IconCopy className="switch-icon-a" />
				<IconCheck className="switch-icon-b text-success" />
			</span>
		</button>
	);
}
