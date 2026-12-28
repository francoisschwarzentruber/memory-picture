/**
 * Scans a snippet of C and extracts the storage produced by its literals.
 *
 * The subset understood here is deliberately small: string and character
 * literals, the name an identifier (or dotted member) was initialised with,
 * and successive writes to the same indexed storage, which are joined into a
 * single contiguous block. Types are not resolved and expressions other than
 * a literal override are not evaluated.
 */

const encoder = new TextEncoder();

const SIMPLE_ESCAPES = new Map([
	["n", 10],
	["t", 9],
	["r", 13],
	["0", 0],
	["\\", 92],
	["'", 39],
	['"', 34],
	["a", 7],
	["b", 8],
	["f", 12],
	["v", 11],
	["?", 63],
]);

const WHITESPACE = new Set([" ", "\t", "\r", "\f", "\v"]);

function isIdentStart(ch) {
	return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_";
}

function isIdentPart(ch) {
	return isIdentStart(ch) || (ch >= "0" && ch <= "9");
}

function isOctalDigit(ch) {
	return ch >= "0" && ch <= "7";
}

function isHexDigit(ch) {
	return (ch >= "0" && ch <= "9") || (ch >= "a" && ch <= "f") || (ch >= "A" && ch <= "F");
}

/**
 * Reads the escape sequence starting at `i`, where `code[i] === "\\"`.
 */
function readEscape(code, i) {
	const ch = code[i + 1];
	if (ch === undefined) return { value: 92, end: i + 1 };

	if (ch === "x") {
		let j = i + 2;
		let digits = "";
		while (j < code.length && digits.length < 2 && isHexDigit(code[j])) {
			digits += code[j];
			j++;
		}
		if (digits === "") return { value: 120, end: i + 2 };
		return { value: Number.parseInt(digits, 16) & 0xff, end: j };
	}

	if (isOctalDigit(ch)) {
		let j = i + 1;
		let digits = "";
		while (j < code.length && digits.length < 3 && isOctalDigit(code[j])) {
			digits += code[j];
			j++;
		}
		return { value: Number.parseInt(digits, 8) & 0xff, end: j };
	}

	if (SIMPLE_ESCAPES.has(ch)) {
		return { value: SIMPLE_ESCAPES.get(ch), end: i + 2 };
	}

	return { value: ch.codePointAt(0) & 0xff, end: i + 2 };
}

/** Appends a source character as its UTF-8 bytes. */
function pushCharacter(bytes, ch) {
	if (ch.codePointAt(0) < 0x80) {
		bytes.push(ch.charCodeAt(0));
		return;
	}
	for (const byte of encoder.encode(ch)) bytes.push(byte);
}

/**
 * Reads the literal whose opening quote sits at `start`.
 *
 * A raw newline ends a literal that was never closed, matching the compiler's
 * refusal to span lines; the bytes read so far are kept and `terminated` is
 * false, so callers can carry on with the rest of the snippet.
 */
function readLiteral(code, start) {
	const quote = code[start];
	const bytes = [];
	let i = start + 1;
	let terminated = false;

	while (i < code.length) {
		const ch = code[i];
		if (ch === "\\") {
			const escape = readEscape(code, i);
			bytes.push(escape.value);
			i = escape.end;
			continue;
		}
		if (ch === quote) {
			i++;
			terminated = true;
			break;
		}
		if (ch === "\n") break;
		pushCharacter(bytes, ch);
		i++;
	}

	return { bytes, end: i, terminated };
}

function skipBackSpaces(code, i) {
	while (i >= 0 && WHITESPACE.has(code[i])) i--;
	return i;
}

function readIdentBackwards(code, i) {
	if (i < 0 || !isIdentPart(code[i])) return null;
	let j = i;
	while (j >= 0 && isIdentPart(code[j])) j--;
	return { name: code.slice(j + 1, i + 1), start: j };
}

/**
 * Reconstructs the left-hand side of an assignment from its `=`, scanning
 * backwards. Handles a trailing `[...]`, a dotted path `obj.s`, and a
 * leading `*`. Returns null when there is nothing assignable.
 */
function parseAssignmentTarget(code, eqIndex) {
	let i = skipBackSpaces(code, eqIndex - 1);
	let index = null;
	let hasBrackets = false;

	if (i >= 0 && code[i] === "]") {
		let depth = 0;
		let j = i;
		while (j >= 0) {
			const ch = code[j];
			if (ch === "]") {
				depth++;
			} else if (ch === "[") {
				depth--;
				if (depth === 0) break;
			}
			j--;
		}
		if (j < 0) return null;
		const inner = code.slice(j + 1, i).trim();
		if (/^\d+$/.test(inner)) index = Number.parseInt(inner, 10);
		hasBrackets = true;
		i = skipBackSpaces(code, j - 1);
	}

	const components = [];
	for (;;) {
		const ident = readIdentBackwards(code, i);
		if (ident === null) break;
		components.push(ident.name);
		i = ident.start; // points at the character just before the identifier
		const ch = i >= 0 ? code[i] : undefined;
		if (ch === ".") {
			i--;
			continue;
		}
		break;
	}
	if (components.length === 0) return null;

	return {
		base: components.slice().reverse().join("."),
		name: components[0],
		index,
		hasBrackets,
	};
}

/**
 * Joins consecutive char writes to the same storage into one contiguous
 * block. `obj.s[0] = 'B'; ... obj.s[3] = '\\n';` becomes a single 4-byte row
 * called `obj.s` rather than four isolated one-byte cells.
 */
function mergeCharRuns(blocks) {
	const runs = new Map();
	const out = [];

	for (const block of blocks) {
		if (block.kind === "char" && block.base !== null && block.itemIndex !== null) {
			if (!runs.has(block.base)) runs.set(block.base, []);
			runs.get(block.base).push({ index: block.itemIndex, block });
			continue;
		}
		out.push(block);
	}

	const finish = (run) => ({
		kind: "char",
		base: run.base,
		bytes: run.bytes,
		terminated: true,
		name: run.base,
		isArray: true,
		itemIndex: null,
	});

	for (const [base, entries] of runs) {
		entries.sort((a, b) => a.index - b.index);
		let current = null;
		for (const { index, block } of entries) {
			if (current === null || current.lastIndex + 1 !== index) {
				if (current !== null) out.push(finish(current));
				current = { base, lastIndex: index, bytes: [...block.bytes] };
			} else {
				current.lastIndex = index;
				current.bytes.push(...block.bytes);
			}
		}
		if (current !== null) out.push(finish(current));
	}

	return out;
}

/**
 * @returns {Array<{bytes: number[], kind: "string"|"char",
 *                  terminated: boolean, name: string|null, base: string|null,
 *                  itemIndex: number|null, isArray: boolean}>}
 * One entry per allocation, in source order. `bytes` is the block's storage:
 * a string literal includes its terminating NUL, a character constant does
 * not, and a merged span of indexed writes holds every written byte.
 */
export function parseCode(source) {
	const code = String(source ?? "");
	const blocks = [];

	let i = 0;
	let atLineStart = true;
	let inDirective = false;

	while (i < code.length) {
		const ch = code[i];

		if (ch === "\n") {
			i++;
			atLineStart = true;
			inDirective = false;
			continue;
		}

		if (WHITESPACE.has(ch)) {
			i++;
			continue;
		}

		// `#include "foo.h"` and friends are not memory the snippet allocates.
		if (atLineStart && ch === "#") {
			inDirective = true;
			atLineStart = false;
			i++;
			continue;
		}
		atLineStart = false;
		if (inDirective) {
			i++;
			continue;
		}

		if (ch === "/" && code[i + 1] === "/") {
			while (i < code.length && code[i] !== "\n") i++;
			continue;
		}

		if (ch === "/" && code[i + 1] === "*") {
			i += 2;
			while (i < code.length && !(code[i] === "*" && code[i + 1] === "/")) i++;
			i = Math.min(i + 2, code.length);
			continue;
		}

		if (ch === "=" && code[i + 1] !== "=" && code[i - 1] !== "=" && code[i - 1] !== "!" && code[i - 1] !== "<" && code[i - 1] !== ">") {
			const target = parseAssignmentTarget(code, i);
			// Bind the target only when a literal directly follows the `=`.
			let j = i + 1;
			while (j < code.length && WHITESPACE.has(code[j])) j++;
			if (code[j] === "'" || code[j] === '"') {
				const literal = readLiteral(code, j);
				const isString = code[j] === '"';
				blocks.push({
					bytes: isString ? [...literal.bytes, 0] : literal.bytes.slice(0, 1),
					kind: isString ? "string" : "char",
					terminated: literal.terminated,
					name: target?.name ?? null,
					base: target?.base ?? null,
					itemIndex: isString ? null : (target?.index ?? null),
					isArray: target?.hasBrackets ?? false,
				});
				i = literal.end;
				continue;
			}
			i++;
			continue;
		}

		// A literal anywhere else: unbound, just storage on its own.
		if (ch === '"' || ch === "'") {
			const literal = readLiteral(code, i);
			const isChar = ch === "'";
			blocks.push({
				bytes: isChar ? literal.bytes.slice(0, 1) : [...literal.bytes, 0],
				kind: isChar ? "char" : "string",
				terminated: literal.terminated,
				name: null,
				base: null,
				itemIndex: null,
				isArray: false,
			});
			i = literal.end;
			continue;
		}

		i++;
	}

	return mergeCharRuns(blocks);
}