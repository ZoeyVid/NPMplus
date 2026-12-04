import { CopyButton } from "src/components";

export function CodeBlock({ code }) {
	return (
		<div className="code-block code-block-scroll">
			{code && <CopyButton text={code} className="code-block-copy" />}
			<pre>
				<code>{code}</code>
			</pre>
		</div>
	);
}
