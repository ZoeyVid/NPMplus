import { createPopper } from "@popperjs/core";
import { cloneElement, useRef, useState } from "react";
import { createPortal } from "react-dom";

export function Popover({ placement, content, children }) {
	const reference = useRef(null);
	const [open, setOpen] = useState(false);

	return (
		<>
			{cloneElement(children, {
				ref: reference,
				onMouseEnter: () => setOpen(true),
				onMouseLeave: () => setOpen(false),
				onFocus: () => setOpen(true),
				onBlur: () => setOpen(false),
			})}
			{open &&
				createPortal(
					<div
						ref={(popover) => {
							const instance = createPopper(reference.current, popover, {
								placement,
								modifiers: [
									{ name: "offset", options: { offset: [0, 8] } },
									{ name: "arrow", options: { element: ".popover-arrow" } },
									{ name: "preventOverflow", options: { boundary: document.body, padding: 5 } },
								],
							});
							return () => instance.destroy();
						}}
						className="popover bs-popover-auto"
					>
						<div className="popover-arrow" />
						<div className="popover-body">{content}</div>
					</div>,
					document.body,
				)}
		</>
	);
}
