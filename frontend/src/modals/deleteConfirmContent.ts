// Resolve what DeleteConfirmModal's confirm button renders.
//
// An explicit `confirmLabel` node (e.g. <T id="crowdsec.unban" />) takes
// precedence so callers can label non-delete actions precisely; otherwise the
// button falls back to the `tTitle` translation key, defaulting to
// "action.delete". Extracted from the component so the precedence rule is unit
// testable under `node --test` (which cannot render JSX).
export type ConfirmContent = { kind: "node"; value: unknown } | { kind: "key"; value: string };

export const resolveConfirmContent = (confirmLabel: unknown, tTitle?: string): ConfirmContent =>
	confirmLabel === undefined || confirmLabel === null
		? { kind: "key", value: tTitle ?? "action.delete" }
		: { kind: "node", value: confirmLabel };
