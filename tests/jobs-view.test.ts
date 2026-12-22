import assert from "node:assert/strict";
import test from "node:test";
import { getKeybindings, TuiAltScreen, visibleWidth, type Terminal, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { loadThemeFromPath } from "../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js";
import type { JobRecord } from "../lib/background-jobs.ts";
import { highlightJobsCommand } from "../lib/jobs-command-highlight.ts";
import { JobsView, type JobsViewDeps } from "../lib/jobs-view.ts";
import { stripAnsi } from "../lib/terminal-theme.ts";

const theme = { fg: (_role: string, text: string) => text };

function job(overrides: Partial<JobRecord> & Pick<JobRecord, "id">): JobRecord {
	return {
		kind: "command",
		label: overrides.id,
		command: `run ${overrides.id}`,
		cwd: "/repo",
		ownerSessionId: "s1",
		outputPath: `/tmp/jobs/${overrides.id}.log`,
		startedAt: 0,
		status: "running",
		tail: [],
		...overrides,
	};
}

function harness(jobs: JobRecord[], rows = 14, colors: JobsViewDeps["theme"] = theme) {
	const stopped: string[] = [];
	let closed = 0;
	let renders = 0;
	const view = new JobsView({
		theme: colors,
		rows: () => rows,
		jobs: () => jobs,
		now: () => 125_000,
		onStop: (selected) => { stopped.push(selected.id); },
		onClose: () => { closed += 1; },
		requestRender: () => { renders += 1; },
	});
	const interaction = view;
	const frame = (width = 100) => interaction.render(width);
	const screen = (width = 100) => frame(width).map(stripAnsi);
	return { view, interaction, frame, screen, stopped, closed: () => closed, renders: () => renders, setRows: (next: number) => { rows = next; } };
}

function mouse(frame: string[], text: string, type: TuiMouseEvent["type"] = "click", button: TuiMouseEvent["button"] = type === "move" ? "none" : "left"): TuiMouseEvent {
	const lines = frame.map(stripAnsi);
	const y = lines.findIndex((line) => line.includes(text));
	assert.ok(y >= 0, `Missing ${text}:\n${lines.join("\n")}`);
	const x = visibleWidth(lines[y]!.slice(0, lines[y]!.indexOf(text)));
	return { type, button, x, y, screenX: x, screenY: y, width: visibleWidth(lines[0]!), height: lines.length, shift: false, alt: false, ctrl: false };
}

function click(h: ReturnType<typeof harness>, frame: string[], text: string): void {
	h.interaction.handleMouse(mouse(frame, text, "press"));
	h.interaction.handleMouse(mouse(frame, text));
}

const gentleTheme = loadThemeFromPath("themes/Gentle.json", "truecolor");

test("the split view lists this session's jobs beside the selected job's details and output tail", () => {
	const h = harness([
		job({ id: "job-1", label: "CI for PR 1834", command: "gh run watch 42 --exit-status", tail: ["check lint: pass", "check test: pending"] }),
		job({ id: "job-2", label: "build", status: "exited", exitCode: 1, endedAt: 4_000 }),
	]);
	try {
		const lines = h.screen();
		assert.equal(lines.length, 14, "the overlay fills the terminal height");
		for (const line of lines) assert.equal(visibleWidth(line), 100, "every row spans the full width");
		const text = lines.join("\n");
		assert.match(lines[0]!, /Jobs · 1 running · 1 finished/);
		assert.match(text, /◐ CI for PR 1834 +2m 5s/);
		assert.match(text, /✗ build +4s/);
		assert.match(text, /gh run watch 42 --exit-status/);
		assert.match(text, /running/);
		assert.match(text, /\/tmp\/jobs\/job-1\.log/);
		assert.match(text, /check test: pending/);
		assert.match(lines.at(-2)!, /s Stop/);
	} finally { h.view.dispose(); }
});

test("j/k move the selection, s stops only a running job, and q closes", () => {
	const h = harness([job({ id: "job-1" }), job({ id: "job-2", status: "exited", exitCode: 0, endedAt: 1_000, tail: ["done"] })]);
	try {
		h.view.handleInput("j");
		const text = h.screen().join("\n");
		assert.match(text, /exited with code 0/);
		assert.match(text, /done/);
		assert.doesNotMatch(h.screen().at(-2)!, /s Stop/, "a finished job offers no stop");
		h.view.handleInput("s");
		assert.deepEqual(h.stopped, []);
		h.view.handleInput("k");
		h.view.handleInput("s");
		assert.deepEqual(h.stopped, ["job-1"]);
		h.view.handleInput("q");
		assert.equal(h.closed(), 1);
	} finally { h.view.dispose(); }
});

test("jobs show running first and newest first within each group without changing source order", () => {
	const jobs = [
		job({ id: "old-finished", status: "exited", exitCode: 0, startedAt: 1_000, endedAt: 2_000 }),
		job({ id: "old-running", startedAt: 3_000 }),
		job({ id: "new-finished", status: "stopped", startedAt: 9_000, endedAt: 10_000 }),
		job({ id: "new-running", startedAt: 5_000 }),
	];
	const h = harness(jobs);
	try {
		const lines = h.screen();
		const names = ["new-running", "old-running", "new-finished", "old-finished"];
		const positions = names.map((name) => lines.findIndex((line) => line.includes(name)));
		assert.ok(positions.every((index, i) => index > 0 && (i === 0 || index > positions[i - 1]!)));
		h.view.handleInput("s");
		assert.deepEqual(h.stopped, ["new-running"], "the default selection follows display order");
		h.view.handleInput("j");
		h.view.handleInput("s");
		assert.deepEqual(h.stopped, ["new-running", "old-running"], "navigation follows the same sorted order");
		jobs.push(job({ id: "latest-running", startedAt: 11_000 }));
		assert.match(h.screen().join("\n"), /› ◐ old-running/, "a new job preserves selection by ID");
		assert.deepEqual(jobs.map((entry) => entry.id), ["old-finished", "old-running", "new-finished", "new-running", "latest-running"]);
	} finally { h.view.dispose(); }
});

test("initial selection survives new jobs and completion before any keyboard navigation", () => {
	const first = job({ id: "job-A", startedAt: 1_000 });
	const jobs = [first];
	const h = harness(jobs);
	try {
		assert.match(h.screen().join("\n"), /› ◐ job-A/);
		jobs.push(job({ id: "job-B", startedAt: 2_000 }));
		assert.match(h.screen().join("\n"), /› ◐ job-A/, "a newly started job does not steal selection");
		h.view.handleInput("s");
		assert.deepEqual(h.stopped, ["job-A"], "stop still targets the initially selected job");
		first.status = "exited";
		first.exitCode = 0;
		first.endedAt = 3_000;
		assert.match(h.screen().join("\n"), /› ✓ job-A/, "completion does not steal selection");
		assert.match(h.screen().join("\n"), /exited with code 0/);
		h.view.handleInput("s");
		assert.deepEqual(h.stopped, ["job-A"], "stop on a finished selection does not target another running job");
		assert.deepEqual(jobs.map((entry) => entry.id), ["job-A", "job-B"]);
	} finally { h.view.dispose(); }
});

test("an empty session says so", () => {
	const h = harness([]);
	try {
		const text = h.screen().join("\n");
		assert.match(text, /Jobs · 0 running · 0 finished/);
		assert.match(text, /No background jobs in this session/);
	} finally { h.view.dispose(); }
});

test("a narrow terminal shows the list, and tab toggles the selected job's details", () => {
	const h = harness([job({ id: "job-1", label: "ci", command: "gh run watch 7", tail: ["waiting"] })]);
	try {
		let text = h.screen(40).join("\n");
		assert.match(text, /◐ ci/);
		assert.doesNotMatch(text, /gh run watch 7/);
		h.view.handleInput("\t");
		text = h.screen(40).join("\n");
		assert.match(text, /gh run watch 7/);
		assert.match(text, /waiting/);
		h.view.handleInput("\u001b");
		assert.equal(h.closed(), 0, "escape from details goes back to the list first");
		assert.doesNotMatch(h.screen(40).join("\n"), /gh run watch 7/);
		h.view.handleInput("\u001b");
		assert.equal(h.closed(), 1);
	} finally { h.view.dispose(); }
});

test("a monitor shows its kind and event count in the list and details", () => {
	const h = harness([job({ id: "job-1", kind: "monitor", label: "errors", command: "tail -f app.log | grep ERROR", events: 3, tail: ["ERROR x"] })]);
	try {
		const text = h.screen().join("\n");
		assert.match(text, /◉ errors/);
		assert.match(text, /Status +running · .* · 3 events/);
	} finally { h.view.dispose(); }
});

test("pointer hover uses the shared warning role without selecting, stopping or repeatedly redrawing", () => {
	const h = harness([job({ id: "first" }), job({ id: "second" })], 14, gentleTheme);
	try {
		let frame = h.frame();
		const event = mouse(frame, "second", "move");
		const before = h.renders();
		assert.equal(h.interaction.handleMouse(event)?.render, true);
		frame = h.frame();
		const hovered = frame[event.y]!;
		assert.ok(hovered.includes(gentleTheme.getFgAnsi("warning")), "the rendered job row uses the warning token");
		assert.match(frame.map(stripAnsi).join("\n"), /› ◐ first/);
		assert.deepEqual(h.stopped, []);
		assert.equal(h.closed(), 0);
		assert.equal(h.interaction.handleMouse(event)?.render, false, "the same target does not redraw");
		assert.equal(h.renders(), before);
		const blank = { ...event, x: 3, screenX: 3, y: 7, screenY: 7 };
		h.interaction.handleMouse(blank);
		assert.equal(h.renders(), before + 1, "moving to a blank row clears the hover");
		assert.ok(!h.frame()[event.y]!.includes(gentleTheme.getFgAnsi("warning")));
	} finally { h.view.dispose(); }
});

test("clicking a visible row selects its exact job and never implicitly stops it", () => {
	const h = harness([job({ id: "first" }), job({ id: "second", tail: ["second output"] })]);
	try {
		let frame = h.frame();
		h.interaction.handleMouse(mouse(frame, "second", "press"));
		assert.match(h.screen().join("\n"), /› ◐ first/, "press alone does not select");
		frame = h.frame();
		h.interaction.handleMouse(mouse(frame, "second", "click", "right"));
		assert.match(h.screen().join("\n"), /› ◐ first/, "right click does nothing");
		frame = h.frame();
		click(h, frame, "second");
		assert.match(h.screen().join("\n"), /› ◐ second/);
		assert.match(h.screen().join("\n"), /second output/);
		assert.deepEqual(h.stopped, []);
		assert.equal(h.closed(), 0);
	} finally { h.view.dispose(); }
});

test("stale rows, hidden rows and invalid geometry never select or stop a different job", () => {
	const jobs = [job({ id: "first", startedAt: 20 }), job({ id: "second", startedAt: 10 })];
	const h = harness(jobs);
	try {
		const frame = h.frame();
		const stale = mouse(frame, "second");
		jobs.push(job({ id: "newest", startedAt: 30 }));
		h.interaction.handleMouse(stale);
		assert.match(h.screen().join("\n"), /› ◐ first/, "a reordered row is rejected");
		const fresh = h.frame();
		const title = mouse(fresh, "Jobs");
		const blank = { ...title, x: 3, screenX: 3, y: 8, screenY: 8 };
		h.interaction.handleMouse(title);
		h.interaction.handleMouse(blank);
		h.interaction.handleMouse({ ...mouse(fresh, "second"), width: 99 });
		assert.match(h.screen().join("\n"), /› ◐ first/);
		assert.deepEqual(h.stopped, []);
		assert.equal(h.closed(), 0);
	} finally { h.view.dispose(); }
});

test("the explicit stop control rechecks the rendered identity and current running status", () => {
	const first = job({ id: "first" });
	const second = job({ id: "second" });
	const h = harness([first, second], 14, gentleTheme);
	try {
		let frame = h.frame();
		const stop = mouse(frame, "s Stop");
		h.interaction.handleMouse({ ...stop, type: "move", button: "none" });
		assert.ok(h.frame()[stop.y]!.includes(gentleTheme.getFgAnsi("warning")));
		assert.deepEqual(h.stopped, []);
		h.interaction.handleMouse({ ...stop, type: "press" });
		h.view.handleInput("j");
		frame = h.frame();
		h.interaction.handleMouse(mouse(frame, "s Stop"));
		assert.deepEqual(h.stopped, [], "a press on first cannot stop second after selection changes");
		click(h, frame, "s Stop");
		assert.deepEqual(h.stopped, ["second"]);
		frame = h.frame();
		const staleStop = mouse(frame, "s Stop");
		second.status = "exited";
		h.interaction.handleMouse(staleStop);
		assert.deepEqual(h.stopped, ["second"], "a finished job cannot be stopped using an old control");
		assert.doesNotMatch(h.screen().at(-2)!, /s Stop/);
		assert.equal(first.status, "running");
	} finally { h.view.dispose(); }
});

test("narrow details/list and close controls work by click while hidden controls stay inert", () => {
	const h = harness([job({ id: "first" }), job({ id: "second", command: "show second" })], 14, gentleTheme);
	try {
		let frame = h.frame(40);
		click(h, frame, "second");
		frame = h.frame(40);
		assert.match(frame.map(stripAnsi).join("\n"), /show second/);
		assert.doesNotMatch(frame.map(stripAnsi).join("\n"), /› ◐ second/);
		const back = mouse(frame, "tab list", "move");
		h.interaction.handleMouse(back);
		assert.ok(h.frame(40)[back.y]!.includes(gentleTheme.getFgAnsi("warning")));
		frame = h.frame(40);
		click(h, frame, "tab list");
		frame = h.frame(40);
		assert.match(frame.map(stripAnsi).join("\n"), /› ◐ second/);
		click(h, frame, "tab details");
		frame = h.frame(40);
		assert.match(frame.map(stripAnsi).join("\n"), /show second/);
		const close = mouse(frame, "q close", "move");
		h.interaction.handleMouse(close);
		assert.ok(h.frame(40)[close.y]!.includes(gentleTheme.getFgAnsi("warning")));
		assert.equal(h.closed(), 0, "hovering close does not close the overlay");
		click(h, h.frame(40), "q close");
		assert.equal(h.closed(), 1);
		assert.deepEqual(h.stopped, []);
	} finally { h.view.dispose(); }
});

test("very narrow details retain visible mouse back and close controls", () => {
	for (const width of [12, 14, 20, 24, 30, 40]) {
		const h = harness([job({ id: "first" }), job({ id: "second", command: "second detail" })]);
		try {
			h.frame(width);
			h.view.handleInput("\t");
			let frame = h.frame(width);
			const footer = stripAnsi(frame.at(-2)!);
			const back = footer.includes("tab list") ? "tab list" : "←";
			const close = footer.includes("q close") ? "q close" : "×";
			assert.ok(footer.includes(back) && footer.includes(close), `${width} columns: ${footer}`);
			click(h, frame, back);
			frame = h.frame(width);
			const listFooter = stripAnsi(frame.at(-2)!);
			assert.ok(listFooter.includes("tab details") || listFooter.includes("→"), `${width} columns: ${listFooter}`);
			assert.deepEqual(h.stopped, []);
			assert.equal(h.closed(), 0);
		} finally { h.view.dispose(); }
	}
});

test("a changed row under a pending press cannot select the replacement", () => {
	const jobs = [job({ id: "first", startedAt: 20 }), job({ id: "second", startedAt: 10 })];
	const h = harness(jobs);
	try {
		const before = h.frame();
		const row = mouse(before, "second");
		h.interaction.handleMouse({ ...row, type: "press" });
		jobs.push(job({ id: "newest", startedAt: 30 }));
		h.frame();
		h.interaction.handleMouse(row);
		assert.match(h.screen().join("\n"), /› ◐ first/);
		assert.deepEqual(h.stopped, []);
		assert.equal(h.closed(), 0);
	} finally { h.view.dispose(); }
});

test("scrolled lists target only the visible job identities and fallback close remains clickable", () => {
	const h = harness(Array.from({ length: 6 }, (_, index) => job({ id: `job-${index}`, startedAt: 6 - index })), 6);
	try {
		const stale = mouse(h.frame(), "job-1");
		for (let index = 0; index < 4; index += 1) h.view.handleInput("j");
		h.interaction.handleMouse(stale);
		let frame = h.frame();
		assert.match(frame.map(stripAnsi).join("\n"), /› ◐ job-4/);
		assert.ok(!frame.map(stripAnsi).some((line) => line.includes("job-0")));
		click(h, frame, "job-3");
		assert.match(h.screen().join("\n"), /› ◐ job-3/);
		assert.deepEqual(h.stopped, []);
		frame = h.frame(8);
		click(h, frame, "×");
		assert.equal(h.closed(), 1);
	} finally { h.view.dispose(); }
});

test("resize, invalidation and disposal discard pointer geometry and hover", () => {
	const h = harness([job({ id: "first" }), job({ id: "second" })], 14, gentleTheme);
	try {
		let frame = h.frame();
		const row = mouse(frame, "second");
		h.interaction.handleMouse({ ...row, type: "move", button: "none" });
		h.setRows(8);
		h.interaction.handleMouse(row);
		assert.deepEqual(h.stopped, []);
		frame = h.frame(80);
		assert.ok(!frame.join("\n").includes(gentleTheme.getFgAnsi("warning")));
		assert.match(frame.map(stripAnsi).join("\n"), /› ◐ first/);
		const fresh = mouse(frame, "second");
		h.interaction.handleMouse({ ...fresh, type: "move", button: "none" });
		assert.ok(h.frame(80)[fresh.y]!.includes(gentleTheme.getFgAnsi("warning")));
		h.view.invalidate();
		h.interaction.handleMouse(fresh);
		frame = h.frame(80);
		assert.ok(!frame.join("\n").includes(gentleTheme.getFgAnsi("warning")));
		assert.match(frame.map(stripAnsi).join("\n"), /› ◐ first/);
		h.interaction.handleMouse({ ...fresh, type: "move", button: "none" });
		h.view.dispose();
		h.interaction.handleMouse(fresh);
		assert.ok(!h.frame(80).join("\n").includes(gentleTheme.getFgAnsi("warning")));
		assert.deepEqual(h.stopped, []);
		assert.equal(h.closed(), 0);
	} finally { h.view.dispose(); }
});

test("real centered TuiAltScreen SGR events hover, select and stop the visible job", () => {
	let input: ((data: string) => void) | undefined;
	const terminal: Terminal = {
		start(onInput) { input = onInput; }, stop() {}, async drainInput() {}, write() {}, get columns() { return 120; }, get rows() { return 30; }, get kittyProtocolActive() { return false; }, moveBy() {}, hideCursor() {}, showCursor() {}, clearLine() {}, clearFromCursor() {}, clearScreen() {}, setTitle() {}, setProgress() {}, setProgramStatus() {},
	};
	const h = harness([job({ id: "first" }), job({ id: "second" })], 14, gentleTheme);
	const tui = new TuiAltScreen(terminal, false, undefined, { mouse: true });
	const overlay = tui.showOverlay(h.interaction, { anchor: "center", width: 80, maxHeight: 14 });
	tui.start();
	tui.renderNow(true);
	try {
		const bounds = overlay.getBounds();
		assert.ok(bounds && bounds.col > 0 && bounds.row > 0);
		let frame = h.frame(80);
		const row = mouse(frame, "second");
		const x = bounds.col + row.x + 1, y = bounds.row + row.y + 1;
		input?.(`\x1b[<35;${x};${y}M`);
		frame = h.frame(80);
		assert.ok(frame[row.y]!.includes(gentleTheme.getFgAnsi("warning")));
		assert.match(frame.map(stripAnsi).join("\n"), /› ◐ first/);
		input?.("\x1b[<35;1;1M");
		assert.ok(h.frame(80)[row.y]!.includes(gentleTheme.getFgAnsi("warning")), "native overlay dispatch does not deliver outside-card motion");
		input?.(`\x1b[<0;${x};${y}M`);
		input?.(`\x1b[<0;${x};${y}m`);
		tui.renderNow(true);
		frame = h.frame(80);
		assert.match(frame.map(stripAnsi).join("\n"), /› ◐ second/);
		assert.deepEqual(h.stopped, []);
		const stop = mouse(frame, "s Stop");
		const sx = bounds.col + stop.x + 1, sy = bounds.row + stop.y + 1;
		input?.(`\x1b[<0;${sx};${sy}M`);
		input?.(`\x1b[<0;${sx};${sy}m`);
		assert.deepEqual(h.stopped, ["second"]);
	} finally { tui.stop(); h.view.dispose(); }
});

const detailColumn = (lines: string[]) => lines.slice(1, -2).map((line) => (line.split("│")[2] ?? "").replace(/^ /, "").trimEnd());
const longCommand = Array.from({ length: 40 }, (_, index) => `--flag-${index}=value${index}`).join(" ");

test("the selected job's command wraps to the detail pane's width instead of being cut", () => {
	const h = harness([job({ id: "build", command: longCommand })], 30);
	const detail = detailColumn(h.screen(100));
	const start = detail.findIndex((line) => line.startsWith("Command "));
	const end = detail.findIndex((line, index) => index > start && line === "");
	assert.ok(start >= 0 && end > start + 1, detail.join("\n"));
	const wrapped = detail.slice(start, end);
	assert.ok(wrapped.every((line) => !line.includes("…")), wrapped.join("\n"));
	assert.equal(wrapped.map((line, index) => index === 0 ? line.slice("Command ".length) : line.trim()).join(" "), longCommand);
});

function foregrounds(line: string): string[] {
	let foreground = "";
	return (line.match(/\x1b\[[0-9;]*m|./gu) ?? []).flatMap((part) => {
		if (!part.startsWith("\x1b")) return [foreground];
		if (part.startsWith("\x1b[38;")) foreground = part;
		else if (part === "\x1b[39m" || part === "\x1b[0m") foreground = "";
		return [];
	});
}

test("Gentle colors executables, numbers and strings in a Bash command chain", () => {
	const spans: Array<[string, string?]> = [["test", "mdCode"], [" -f package.json && "], ["glab", "mdCode"], [" mr view "], ["42", "syntaxNumber"], [" "], ['"a && git"', "syntaxString"], [" && "], ["git", "mdCode"], [" clone git && "], ["git", "mdCode"], [" diff --name-only"]];
	const command = spans.map(([text]) => text).join("");
	const h = harness([job({ id: "branch", command })], 14, gentleTheme);
	try {
		const line = h.frame(180).find((row) => stripAnsi(row).includes(`Command ${command}`));
		assert.ok(line, "the real Jobs frame displays the complete command");
		const start = stripAnsi(line).indexOf(command);
		const colors = foregrounds(line).slice(start, start + command.length);
		assert.deepEqual(colors, spans.flatMap(([text, role]) => [...text].map(() => role ? gentleTheme.getFgAnsi(role as "mdCode") : "")), "test, glab and both git executables use the Gentle green; arguments and operators stay neutral");
	} finally { h.view.dispose(); }
});

test("Gentle command color resumes on wrapped executable cells and resets before padding and arguments", () => {
	const executable = `./${"long-tool-".repeat(5)}run`;
	const h = harness([job({ id: "branch", command: `${executable} --flag` })], 14, gentleTheme);
	try {
		const frame = h.frame(60);
		const start = frame.findIndex((row) => stripAnsi(row).includes("Command "));
		const end = frame.findIndex((row) => stripAnsi(row).includes("No output yet.")) - 1;
		assert.ok(start >= 0 && end > start + 1);
		const column = stripAnsi(frame[start]!).indexOf("Command ") + "Command ".length;
		const green = gentleTheme.getFgAnsi("mdCode");
		let colored = "";
		let rest = "";
		for (const line of frame.slice(start, end)) {
			assert.equal(visibleWidth(line), 60);
			const text = stripAnsi(line);
			const colors = foregrounds(line);
			assert.equal(colors[column - 1], "", "the continuation indent does not inherit green");
			assert.equal(colors.at(-1), gentleTheme.getFgAnsi("border"), "the frame keeps its border color");
			for (let index = column; index < text.length - 1; index++) {
				if (colors[index] === green) colored += text[index];
				else {
					assert.equal(colors[index], "", "arguments and padding stay neutral");
					rest += text[index];
				}
			}
		}
		assert.equal(colored, executable);
		assert.equal(rest.trim(), "--flag");
	} finally { h.view.dispose(); }
});

test("command coloring preserves safe cleaning, wide argument wrapping, paging and plain logs", () => {
	const command = `pr\x1b[31mintf\x1b[0m\t'${"wide界-token".repeat(8)}'\n --flag\x1b]0;unsafe\x07`;
	const tail = Array.from({ length: 12 }, (_, index) => `\x1b[31moutput line ${index}\x1b[0m`);
	const jobs = [job({ id: "build", command, tail })];
	const green = gentleTheme.getFgAnsi("mdCode");
	const plain = harness(jobs, 8);
	const colored = harness(jobs, 8, { fg: (role, text) => role === "mdCode" ? gentleTheme.fg(role, text) : text });
	try {
		const first = colored.frame();
		assert.deepEqual(first.map(stripAnsi), plain.screen());
		assert.ok(first.some((line) => line.includes(`Command ${green}printf\x1b[39m    '`)));
		const continuation = first.find((line) => !line.includes("Command") && line.includes("wide"));
		assert.ok(continuation && !continuation.includes(green), "wrapped arguments stay neutral");
		assert.doesNotMatch(first.join("\n"), /unsafe|\x1b\[31m/);
		for (const line of first) assert.equal(visibleWidth(line), 100);
		for (const h of [plain, colored]) h.view.handleInput("\n");
		const paged = colored.frame();
		assert.deepEqual(paged, plain.frame(), "paging onto the output does not syntax-highlight it or restore its raw ANSI");
		assert.ok(paged.some((line) => line.includes("output line")));
		for (const h of [plain, colored]) h.view.handleInput("\x0b");
		assert.deepEqual(colored.frame(), first);
	} finally { plain.view.dispose(); colored.view.dispose(); }
});

test("command colors are reused across running refreshes and resizes, then refreshed for new commands and themes", () => {
	const running = job({ id: "build", command: "printf 'first'" });
	let color = "\x1b[31m";
	const calls: string[] = [];
	const jobs = [running];
	const h = harness(jobs, 14, { fg: (role, text) => {
		if (role !== "mdCode") return text;
		calls.push(text);
		return `${color}${text}\x1b[39m`;
	} });
	try {
		assert.ok(h.frame().some((line) => line.includes(`${color}printf\x1b[39m 'first'`)));
		running.tail.push("new output");
		assert.ok(h.frame().some((line) => line.includes("new output")));
		assert.ok(h.frame(80).some((line) => line.includes(`${color}printf\x1b[39m 'first'`)));
		assert.deepEqual(calls, ["printf"]);
		const next = job({ id: "publish", command: "echo 'second'" });
		jobs.push(next);
		h.view.handleInput("j");
		assert.ok(h.frame().some((line) => line.includes(`${color}echo\x1b[39m 'second'`)));
		color = "\x1b[35m";
		h.view.invalidate();
		const themed = h.frame().join("\n");
		assert.ok(themed.includes(`${color}echo\x1b[39m 'second'`));
		assert.ok(!themed.includes("\x1b[31m"));
		assert.deepEqual(calls, ["printf", "echo", "echo"]);
	} finally { h.view.dispose(); }
});

test("Jobs pages only overflowing details and resolves each direction independently", (t) => {
	const bindings = getKeybindings();
	const previous = bindings.getUserBindings();
	t.after(() => bindings.setUserBindings(previous));
	bindings.setUserBindings({ "tui.altScreen.halfPageDown": "alt+n" });
	const h = harness([job({ id: "build", command: longCommand })], 12);
	const first = detailColumn(h.screen(100));
	assert.match(h.screen(100).at(-2)!, /alt\+n/);
	h.interaction.handleInput("\x1b[106;5u");
	assert.deepEqual(detailColumn(h.screen(100)), first);
	h.interaction.handleInput("\x1bn");
	assert.equal(detailColumn(h.screen(100))[0], first[Math.floor(first.length / 2)]);
	h.interaction.handleInput("\x0b");
	assert.deepEqual(detailColumn(h.screen(100)), first);
	const narrow = harness([job({ id: "build", command: longCommand })], 12);
	const list = narrow.screen(50);
	narrow.interaction.handleInput("\x1bn");
	assert.deepEqual(narrow.screen(50), list);
	narrow.interaction.handleInput("\r");
	const details = narrow.screen(50);
	assert.notDeepEqual(details, list);
	narrow.interaction.handleInput("\n");
	assert.deepEqual(narrow.screen(50), details);
	narrow.interaction.handleInput("\r");
	assert.deepEqual(narrow.screen(50), list);
	narrow.interaction.handleInput("\n");
	assert.deepEqual(narrow.screen(50), details);
});

test("Ctrl+J pages the details down and Ctrl+K pages them up when they do not fit", () => {
	const tail = Array.from({ length: 20 }, (_, index) => `output line ${index}`);
	const h = harness([job({ id: "build", command: longCommand, tail })], 12);
	const first = detailColumn(h.screen(100));
	assert.ok(first.some((line) => line.startsWith("build · build")), first.join("\n"));
	for (const ctrlJ of ["\n", "\x1b[106;5u"]) {
		const before = h.renders();
		h.interaction.handleInput(ctrlJ);
		assert.equal(h.renders(), before + 1);
	}
	const paged = detailColumn(h.screen(100));
	assert.ok(!paged.some((line) => line.startsWith("build · build")), paged.join("\n"));
	assert.ok(paged.some((line) => line.startsWith("output line")), paged.join("\n"));
	for (let page = 0; page < 10; page += 1) h.interaction.handleInput("\n");
	assert.ok(detailColumn(h.screen(100)).some((line) => line === "output line 19"));
	h.interaction.handleInput("\x0b");
	h.interaction.handleInput("\x1b[107;5u");
	for (let page = 0; page < 10; page += 1) h.interaction.handleInput("\x0b");
	assert.deepEqual(detailColumn(h.screen(100)), first);
});

test("Ctrl+K and Ctrl+J leave details that fit unchanged, and Enter still toggles the details", () => {
	const h = harness([job({ id: "build", tail: ["done"] })], 14);
	const first = h.screen(100);
	h.interaction.handleInput("\x0b");
	assert.deepEqual(h.screen(100), first);
	const narrow = harness([job({ id: "build", tail: ["done"] })], 14);
	const list = narrow.screen(50);
	narrow.interaction.handleInput("\n");
	assert.notDeepEqual(narrow.screen(50), list);
});

test("a new selection starts its details at the first page", () => {
	const tail = Array.from({ length: 20 }, (_, index) => `output line ${index}`);
	const h = harness([job({ id: "a", command: longCommand, tail, startedAt: 2 }), job({ id: "b", command: longCommand, tail, startedAt: 1 })], 12);
	h.screen(100);
	h.interaction.handleInput("\n");
	h.interaction.handleInput("j");
	assert.ok(detailColumn(h.screen(100)).some((line) => line.startsWith("b · b")));
});

const script = [
	"set -eo pipefail",
	"",
	"old=8b3ae00e",
	"check_live() {",
	"\ttest \"$(git rev-parse live)\" = \"$old\"",
	"}",
	"",
	"while git show-ref --quiet \"refs/$ts\" ||",
	"      test -e x; do",
	"  n=$((n+1))",
	"done",
].join("\n");

test("a multi-line command keeps its own lines, indentation and blank lines", () => {
	const h = harness([job({ id: "live", command: `\n${script}\n` })], 30);
	try {
		const detail = detailColumn(h.screen(100));
		const start = detail.findIndex((line) => line.startsWith("Command "));
		const shown = detail.slice(start, start + script.split("\n").length + 1).map((line) => line.slice("Command ".length));
		assert.deepEqual(shown, [...script.replace("\t", "    ").split("\n"), ""]);
	} finally { h.view.dispose(); }
});

test("status and output stay above the command, so a long script never hides them", () => {
	const h = harness([job({ id: "live", command: Array.from({ length: 40 }, () => script).join("\n") })], 14);
	try {
		const detail = detailColumn(h.screen(100));
		assert.deepEqual(detail.slice(0, 4).map((line) => line.split(" ")[0]), ["live", "Status", "Output", "Command"]);
	} finally { h.view.dispose(); }
});

test("executables are found at every command position of a script, and nowhere else", () => {
	const executables = (command: string) => {
		const words: string[] = [];
		const text = highlightJobsCommand(command, (role, word) => { if (role === "mdCode") words.push(word); return word; });
		assert.equal(stripAnsi(text), command, "highlighting never changes the text");
		return words;
	};
	assert.deepEqual(executables(script.replace("\t", "    ")), ["set", "test", "git", "git", "test"]);
	assert.deepEqual(executables("new=$(git rev-parse HEAD); echo done"), ["git", "echo"], "a substitution starts a command inside an assignment");
	assert.deepEqual(executables("branches=(feat/a\n  local/b)\nfor b in a b; do\n  git merge $b\ndone"), ["git"], "array items and loop words are data");
	assert.deepEqual(executables("python3 - <<'PY'\nimport os\nprint(1)\nPY\necho ok"), ["python3", "echo"], "a heredoc body is data");
	assert.deepEqual(executables("git log \\\n  oneline # not a command\nls 2>&1 > out | wc -l"), ["git", "ls", "wc"], "continuations, comments and redirections start no command");
	assert.deepEqual(executables("pnpm test && git clone echo"), ["pnpm", "git"], "an argument named like a command stays neutral");
	assert.deepEqual(executables("if ! grep -q x f; then exit 1; fi\n(cd dir && make)"), ["grep", "exit", "cd", "make"]);
});

test("the theme's syntax colors cover keywords, strings, variables and functions of the command", () => {
	const h = harness([job({ id: "live", command: script })], 30, gentleTheme);
	try {
		const frame = h.frame(100);
		const colorOf = (rowText: string, text: string) => {
			const line = frame.find((row) => stripAnsi(row).includes(rowText))!;
			return foregrounds(line)[stripAnsi(line).indexOf(text)];
		};
		const green = gentleTheme.getFgAnsi("mdCode");
		assert.equal(colorOf("while git", "git"), green);
		assert.equal(colorOf("test -e", "test"), green, "builtins and programs share one executable color");
		const colors = [green, colorOf("while git", "while"), colorOf("while git", '"refs'), colorOf("while git", "$ts"), colorOf("while git", "show-ref")];
		assert.equal(new Set(colors).size, colors.length, "executable, keyword, string, variable and argument are all distinct");
		assert.equal(colorOf("done", "done"), colorOf("while git", "while"));
		assert.equal(colorOf("check_live()", "check_live"), gentleTheme.getFgAnsi("syntaxFunction"));
		assert.equal(colorOf("git rev-parse", "git"), green, "a substitution inside a string is code, not text");
	} finally { h.view.dispose(); }
});

test("the mouse wheel scrolls overflowing details and the frame shows the position", () => {
	const tail = Array.from({ length: 20 }, (_, index) => `output line ${index}`);
	const h = harness([job({ id: "build", command: script, tail })], 13);
	try {
		// 10 visible rows of: title, status, output, 11 command lines, blank, heading, 20 output lines.
		const wheel = (text: string, wheelDelta: number, width = 100) => h.interaction.handleMouse({ ...mouse(h.frame(width), text, "wheel", "none"), wheelDelta } as TuiMouseEvent);
		const first = h.screen();
		assert.match(first.at(-1)!, / 1-10\/36 ─*╯$/);
		assert.deepEqual(wheel("Status", 3), { handled: true, render: true });
		const scrolled = h.screen();
		assert.match(scrolled.at(-1)!, / 4-13\/36 ─*╯$/);
		assert.ok(detailColumn(scrolled)[0]!.startsWith("Command "));
		assert.equal(visibleWidth(scrolled.at(-1)!), 100);
		wheel("Command", 500);
		assert.match(h.screen().at(-1)!, / 27-36\/36 ─*╯$/);
		assert.deepEqual(wheel("output line", 3), { handled: true, render: false }, "the end stays put");
		wheel("output line", -500);
		assert.deepEqual(h.screen(), first);
		wheel("◐ build", 3);
		assert.deepEqual(h.screen(), first, "the wheel over the list does not move the details");
	} finally { h.view.dispose(); }
});

test("in a narrow terminal the wheel scrolls the details only while they are shown", () => {
	const h = harness([job({ id: "build", command: script })], 9);
	try {
		const list = h.screen(50);
		assert.match(list.at(-1)!, /^╰─+╯$/);
		h.interaction.handleMouse({ ...mouse(h.frame(50), "build", "wheel", "none"), wheelDelta: 3 } as TuiMouseEvent);
		assert.deepEqual(h.screen(50), list);
		h.interaction.handleInput("\t");
		assert.match(h.screen(50).at(-1)!, / 1-6\/\d+ /);
		h.interaction.handleMouse({ ...mouse(h.frame(50), "Status", "wheel", "none"), wheelDelta: 2 } as TuiMouseEvent);
		assert.match(h.screen(50).at(-1)!, / 3-8\/\d+ /);
	} finally { h.view.dispose(); }
});

test("details that fit show no position and ignore the wheel", () => {
	const h = harness([job({ id: "build", tail: ["done"] })], 14);
	try {
		const first = h.screen();
		assert.match(first.at(-1)!, /^╰─+╯$/);
		assert.equal(h.interaction.handleMouse({ ...mouse(h.frame(), "Status", "wheel", "none"), wheelDelta: 3 } as TuiMouseEvent), undefined);
		assert.deepEqual(h.screen(), first);
	} finally { h.view.dispose(); }
});
