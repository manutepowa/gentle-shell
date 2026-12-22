// Display-only scanner that colors a job's Bash command with the theme's syntax
// roles. It follows command position, so an argument named like a builtin
// (`git clone`, `pnpm test`) stays neutral. No shell evaluation.

const ROLE = { EXECUTABLE: "mdCode", KEYWORD: "syntaxKeyword", FUNCTION: "syntaxFunction", STRING: "syntaxString", VARIABLE: "syntaxVariable", NUMBER: "syntaxNumber", COMMENT: "syntaxComment" } as const;

const REDIRECT = /<<<|<<-?|<>|<&|>>|>&|>\||&>>?|[<>]/y;
const VARIABLE = /\$(?:[A-Za-z_][A-Za-z_0-9]*|[0-9@#?*!$-]|\{[^}]*\})/y;
const ASSIGNMENT = /^([A-Za-z_][A-Za-z_0-9]*)(?:\[[^\]]*\])?\+?=/;
const EXECUTABLE = /^[\p{L}\p{N}_./][\p{L}\p{N}_./+-]*$/u;
/** Reserved words, split by whether another command follows them. */
const BEFORE_COMMAND = new Set(["if", "then", "elif", "else", "while", "until", "do", "time", "!", "{"]);
const OTHER_RESERVED = new Set(["for", "case", "select", "function", "fi", "done", "esac", "}"]);

/** One nesting level: the script itself, a `$(…)`/`(…)` body, or a double-quoted string. */
interface Frame {
	quoted: boolean;
	/** False inside arrays, arithmetic and function parentheses, whose words are data. */
	commands: boolean;
	expectsCommand: boolean;
	/** `for`, `case` and `select` take an `in` before their words. */
	expectsIn: boolean;
	redirect: string | undefined;
	wordStart: number;
}

const newFrame = (commands: boolean, quoted = false): Frame => ({ quoted, commands, expectsCommand: commands, expectsIn: false, redirect: undefined, wordStart: -1 });

/** The color role of every character of the script; neutral ones have none. */
function characterRoles(source: string): Array<string | undefined> {
	const roles = new Array<string | undefined>(source.length);
	const paint = (start: number, end: number, role: string) => { roles.fill(role, start, end); };
	const stack = [newFrame(true)];
	const heredocs: string[] = [];
	const matchAt = (pattern: RegExp, index: number) => {
		pattern.lastIndex = index;
		return pattern.exec(source)?.[0];
	};
	const lineEnd = (index: number) => {
		const end = source.indexOf("\n", index);
		return end < 0 ? source.length : end;
	};
	const endWord = (frame: Frame, end: number) => {
		if (frame.wordStart < 0) return;
		const start = frame.wordStart;
		const word = source.slice(start, end);
		frame.wordStart = -1;
		if (frame.redirect) {
			if (frame.redirect === "<<" || frame.redirect === "<<-") heredocs.push(word.replace(/["'\\]/g, ""));
			frame.redirect = undefined;
		} else if (frame.expectsCommand) {
			const name = ASSIGNMENT.exec(word)?.[1];
			if (name) return paint(start, start + name.length, ROLE.VARIABLE);
			frame.expectsCommand = BEFORE_COMMAND.has(word);
			frame.expectsIn = word === "for" || word === "case" || word === "select";
			if (frame.expectsCommand || OTHER_RESERVED.has(word)) paint(start, end, ROLE.KEYWORD);
			else if (EXECUTABLE.test(word)) paint(start, end, ROLE.EXECUTABLE);
		} else if (frame.expectsIn && word === "in") {
			frame.expectsIn = false;
			paint(start, end, ROLE.KEYWORD);
		} else if (/^\d+$/.test(word)) paint(start, end, ROLE.NUMBER);
	};

	let index = 0;
	while (index < source.length) {
		const frame = stack.at(-1)!;
		const char = source[index]!;
		const variable = matchAt(VARIABLE, index);
		if (variable || source.startsWith("$(", index)) {
			if (!frame.quoted && frame.wordStart < 0) frame.wordStart = index;
			if (variable) paint(index, index + variable.length, ROLE.VARIABLE);
			else stack.push(newFrame(source[index + 2] !== "("));
			index += variable?.length ?? 2;
			continue;
		}
		if (frame.quoted) {
			const length = char === "\\" ? 2 : 1;
			paint(index, index + length, ROLE.STRING);
			if (char === '"') stack.pop();
			index += length;
			continue;
		}
		const redirect = matchAt(REDIRECT, index);
		if (redirect) {
			// A leading number is the descriptor (`2>&1`), not a word.
			if (frame.wordStart >= 0 && /^\d+$/.test(source.slice(frame.wordStart, index))) frame.wordStart = -1;
			endWord(frame, index);
			frame.redirect = redirect;
			index += redirect.length;
		} else if (char === "\n" || char === ";" || char === "&" || char === "|") {
			endWord(frame, index);
			frame.expectsCommand = frame.commands;
			frame.redirect = undefined;
			index += 1;
			// Heredoc bodies start on the next line and are data.
			while (char === "\n" && heredocs.length > 0) {
				const delimiter = heredocs.shift();
				let line: string | undefined;
				while (index < source.length && line !== delimiter) {
					line = source.slice(index, lineEnd(index)).trim();
					index = lineEnd(index) + 1;
				}
			}
		} else if (char === " " || source.startsWith("\\\n", index)) {
			endWord(frame, index);
			index += char === " " ? 1 : 2;
		} else if (char === "#" && frame.wordStart < 0) {
			paint(index, lineEnd(index), ROLE.COMMENT);
			index = lineEnd(index);
		} else if (char === ")") {
			if (stack.length > 1) {
				endWord(frame, index);
				stack.pop();
			} else {
				// A `case` pattern: what follows is a command.
				frame.wordStart = -1;
				frame.expectsCommand = true;
			}
			index += 1;
		} else if (char === "(") {
			// After a word this opens an array or a function definition, otherwise a subshell.
			const subshell = frame.wordStart < 0 && source[index + 1] !== "(";
			const word = frame.wordStart < 0 ? "" : source.slice(frame.wordStart, index);
			const assigned = ASSIGNMENT.exec(word)?.[1];
			if (assigned) paint(frame.wordStart, frame.wordStart + assigned.length, ROLE.VARIABLE);
			else if (frame.expectsCommand && source[index + 1] === ")") paint(frame.wordStart, index, ROLE.FUNCTION);
			frame.wordStart = -1;
			frame.redirect = undefined;
			stack.push(newFrame(frame.commands && subshell));
			index += 1;
		} else {
			if (frame.wordStart < 0) frame.wordStart = index;
			if (char === '"') {
				paint(index, index + 1, ROLE.STRING);
				stack.push(newFrame(false, true));
				index += 1;
			} else if (char === "'") {
				const close = source.indexOf("'", index + 1);
				const end = close < 0 ? source.length : close + 1;
				paint(index, end, ROLE.STRING);
				index = end;
			} else index += char === "\\" ? 2 : 1;
		}
	}
	endWord(stack.at(-1)!, source.length);
	return roles;
}

/** Receives already-cleaned text and adds color without changing any of its cells. */
export function highlightJobsCommand(command: string, paint: (role: string, text: string) => string): string {
	const roles = characterRoles(command);
	let result = "";
	for (let start = 0, end = 0; start < command.length; start = end) {
		while (end < command.length && roles[end] === roles[start]) end += 1;
		const text = command.slice(start, end);
		result += roles[start] ? paint(roles[start]!, text) : text;
	}
	return result;
}
