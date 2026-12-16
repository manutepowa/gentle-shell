import { getKeybindings, isKeyRelease, Key, matchesKey, type KeybindingsManager } from "@earendil-works/pi-tui";

const DOWN = "tui.altScreen.halfPageDown";
const UP = "tui.altScreen.halfPageUp";

/** Pi rounds a half-page down, with at least one visible row. */
export function halfPageDelta(data: string, rows: number, keys = getKeybindings()): number {
	if (isKeyRelease(data)) return 0;
	const half = Math.max(1, Math.floor(rows / 2));
	if (keys.matches(data, DOWN)) return half;
	if (keys.matches(data, UP)) return -half;
	return 0;
}

/** Pi also matches bare LF (Ctrl+J) as Enter. Retiring a scroll key must not activate a panel action. */
export function isPanelEnter(data: string, scrollable = true): boolean {
	return (!scrollable || data !== "\n") && matchesKey(data, Key.enter);
}

/** Legacy Ctrl keys page a full screen only for directions Pi leaves unbound. */
export function scrollDelta(data: string, rows: number, bindings?: KeybindingsManager): number {
	const keys = bindings?.getKeys ? bindings : getKeybindings();
	if (isKeyRelease(data)) return 0;
	if (matchesKey(data, Key.pageDown)) return rows;
	if (matchesKey(data, Key.pageUp)) return -rows;
	const half = halfPageDelta(data, rows, keys);
	if (half) return half;
	if (matchesKey(data, Key.ctrl("j")) && !keys.getKeys(DOWN).length) return rows;
	if (matchesKey(data, Key.ctrl("k")) && !keys.getKeys(UP).length) return -rows;
	return 0;
}

export function scrollKeys(bindings?: KeybindingsManager, legacy = true): string {
	const keys = bindings?.getKeys ? bindings : getKeybindings();
	const down = keys.getKeys(DOWN)[0] ?? (legacy ? "ctrl+j" : undefined);
	const up = keys.getKeys(UP)[0] ?? (legacy ? "ctrl+k" : undefined);
	if (down === "ctrl+j" && up === "ctrl+k") return "ctrl+j/k";
	return [down, up].filter(Boolean).join("/");
}
