/**
 * Interprets a small subset of C and returns the memory objects it creates.
 *
 * Each object is a contiguous run of typed blocks (char = 1 byte, int = 4
 * bytes, pointer = 8 bytes, struct = its fields, array = its elements).
 * Arrays own their storage; they only decay to a pointer when passed as a
 * function argument. Pointers record which object/cell they point at so the
 * renderer can draw the arrow and the address without guessing.
 */

const encoder = new TextEncoder();

const POINTER_SIZE = 8;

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
const QUALIFIERS = new Set(["const", "static", "volatile", "extern", "register", "inline", "unsigned", "signed"]);
const BASE_TYPES = new Set(["char", "int", "short", "long", "float", "double", "void"]);
const MULTI_PUNCT = ["==", "!=", "<=", ">=", "&&", "||", "->", "++", "--", "+=", "-=", "*=", "/="];
const CONTROL_KEYWORDS = new Set(["if", "else", "while", "for", "do", "switch", "return", "sizeof"]);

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

	if (SIMPLE_ESCAPES.has(ch)) return { value: SIMPLE_ESCAPES.get(ch), end: i + 2 };
	return { value: ch.codePointAt(0) & 0xff, end: i + 2 };
}

function pushCharacter(bytes, ch) {
	if (ch.codePointAt(0) < 0x80) {
		bytes.push(ch.charCodeAt(0));
		return;
	}
	for (const byte of encoder.encode(ch)) bytes.push(byte);
}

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

function tokenize(code) {
	const tokens = [];
	let i = 0;
	let atLineStart = true;

	while (i < code.length) {
		const ch = code[i];
		if (ch === "\n") {
			i++;
			atLineStart = true;
			continue;
		}
		if (WHITESPACE.has(ch)) {
			i++;
			continue;
		}
		if (atLineStart && ch === "#") {
			while (i < code.length && code[i] !== "\n") i++;
			continue;
		}
		atLineStart = false;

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
		if (ch === '"' || ch === "'") {
			const literal = readLiteral(code, i);
			tokens.push({ type: ch === '"' ? "string" : "char", bytes: literal.bytes, terminated: literal.terminated, index: tokens.length });
			i = literal.end;
			continue;
		}
		if (isIdentStart(ch)) {
			let j = i + 1;
			while (j < code.length && isIdentPart(code[j])) j++;
			tokens.push({ type: "ident", value: code.slice(i, j), index: tokens.length });
			i = j;
			continue;
		}
		if (ch >= "0" && ch <= "9") {
			let j = i + 1;
			if (ch === "0" && (code[i + 1] === "x" || code[i + 1] === "X")) {
				j = i + 2;
				while (j < code.length && isHexDigit(code[j])) j++;
				tokens.push({ type: "number", value: Number.parseInt(code.slice(i + 2, j), 16) || 0, index: tokens.length });
			} else {
				while (j < code.length && code[j] >= "0" && code[j] <= "9") j++;
				tokens.push({ type: "number", value: Number.parseInt(code.slice(i, j), 10), index: tokens.length });
			}
			i = j;
			continue;
		}
		const two = code.slice(i, i + 2);
		if (MULTI_PUNCT.includes(two)) {
			tokens.push({ type: "punct", value: two, index: tokens.length });
			i += 2;
			continue;
		}
		tokens.push({ type: "punct", value: ch, index: tokens.length });
		i++;
	}

	return tokens;
}

const CHAR_TYPE = { kind: "scalar", name: "char", size: 1 };

function pointerTo(type) {
	return { kind: "pointer", target: type, size: POINTER_SIZE };
}

function arrayOf(element, count) {
	return { kind: "array", element, count, size: element.size * count };
}

function scalarType(name, modifiers) {
	let size = 4;
	if (name === "char") size = 1;
	else if (name === "short") size = 2;
	else if (name === "long") size = 8;
	else if (name === "float") size = 4;
	else if (name === "double") size = 8;
	else if (name === "void") size = 0;
	if (modifiers.short) size = 2;
	if (modifiers.long) size = 8;
	return { kind: name === "void" ? "void" : "scalar", name, size };
}

function countCells(type) {
	if (type.kind === "array") return type.count * countCells(type.element);
	if (type.kind === "struct") return type.fields.reduce((total, f) => total + countCells(f.type), 0);
	return 1;
}

function typeAtCell(type, index) {
	if (index < 0) return null;
	if (type.kind === "array") {
		const per = countCells(type.element);
		if (index >= type.count * per) return null;
		return typeAtCell(type.element, index % per);
	}
	if (type.kind === "struct") {
		let offset = 0;
		for (const field of type.fields) {
			const n = countCells(field.type);
			if (index < offset + n) return typeAtCell(field.type, index - offset);
			offset += n;
		}
		return null;
	}
	return index === 0 ? type : null;
}

function makeCells(type, field = null) {
	if (type.kind === "array") {
		const cells = [];
		for (let i = 0; i < type.count; i++) cells.push(...makeCells(type.element));
		return cells;
	}
	if (type.kind === "struct") {
		const cells = [];
		for (const f of type.fields) cells.push(...makeCells(f.type, f.name));
		return cells;
	}
	return [{
		kind: type.kind === "pointer" ? "pointer" : (type.name ?? type.kind),
		size: type.size,
		field,
		value: null,
		target: null,
		isNul: false,
		initialized: false,
	}];
}

class Interpreter {
	constructor() {
		this.structs = new Map();
		this.variables = new Map();
		this.objects = [];
		this.consumed = new Set();
		this.tokens = [];
	}

	addObject(type, name, origin) {
		const obj = { id: this.objects.length, name, type, cells: makeCells(type), origin };
		this.objects.push(obj);
		return obj;
	}

	addLiteral(tok) {
		if (tok.type === "string") {
			const obj = this.addObject(arrayOf(CHAR_TYPE, tok.bytes.length + 1), null, "literal");
			this.fillChars(obj, 0, tok.bytes, tok.terminated);
			return obj;
		}
		const obj = this.addObject(CHAR_TYPE, null, "literal");
		const cell = obj.cells[0];
		cell.value = tok.bytes[0] ?? 0;
		cell.initialized = tok.bytes.length > 0;
		return obj;
	}

	fillChars(obj, start, bytes, terminated = true) {
		const cells = obj.cells;
		for (let k = 0; k < bytes.length && start + k < cells.length; k++) {
			const cell = cells[start + k];
			cell.value = bytes[k];
			cell.initialized = true;
			cell.isNul = false;
		}
		if (terminated && start + bytes.length < cells.length) {
			const nul = cells[start + bytes.length];
			nul.value = 0;
			nul.initialized = true;
			nul.isNul = true;
		}
	}

	setPointer(cell, targetId, cellIndex = 0) {
		if (cell.kind !== "pointer") return;
		cell.initialized = true;
		cell.target = targetId === null ? null : { id: targetId, cellIndex };
	}

	isTypeStart(i) {
		const t = this.tokens[i];
		if (t?.type !== "ident") return false;
		return t.value === "struct" || QUALIFIERS.has(t.value) || BASE_TYPES.has(t.value);
	}

	parseType(i) {
		const tokens = this.tokens;
		let j = i;
		const modifiers = { short: false, long: false };
		while (tokens[j]?.type === "ident" && QUALIFIERS.has(tokens[j].value)) {
			if (tokens[j].value === "short") modifiers.short = true;
			if (tokens[j].value === "long") modifiers.long = true;
			j++;
		}
		let base = null;
		if (tokens[j]?.type === "ident" && tokens[j].value === "struct") {
			j++;
			const name = tokens[j]?.type === "ident" ? tokens[j].value : null;
			if (name !== null) j++;
			const def = name === null ? null : this.structs.get(name);
			base = { kind: "struct", name, size: def?.size ?? 0, fields: def?.fields ?? [] };
		} else if (tokens[j]?.type === "ident" && BASE_TYPES.has(tokens[j].value)) {
			base = scalarType(tokens[j].value, modifiers);
			j++;
		}
		if (base === null) return null;
		let type = base;
		while (tokens[j]?.type === "punct" && tokens[j].value === "*") {
			type = pointerTo(type);
			j++;
		}
		return { type, next: j };
	}

	isStructDefinition(i) {
		const tokens = this.tokens;
		return tokens[i]?.value === "struct" && tokens[i + 1]?.type === "ident" && tokens[i + 2]?.value === "{";
	}

	parseStructDefinition(i) {
		const tokens = this.tokens;
		const name = tokens[i + 1].value;
		let j = i + 3;
		const fields = [];
		while (j < tokens.length && tokens[j].value !== "}") {
			const parsed = this.parseType(j);
			if (parsed === null) {
				j++;
				continue;
			}
			j = parsed.next;
			for (;;) {
				let type = parsed.type;
				while (tokens[j]?.value === "*") {
					type = pointerTo(type);
					j++;
				}
				const fieldName = tokens[j]?.type === "ident" ? tokens[j].value : null;
				if (fieldName !== null) j++;
				if (tokens[j]?.value === "[") {
					let count = 0;
					if (tokens[j + 1]?.type === "number") {
						count = tokens[j + 1].value;
						j += 2;
					} else {
						j++;
					}
					if (tokens[j]?.value === "]") j++;
					type = arrayOf(type, count);
				}
				if (fieldName !== null) fields.push({ name: fieldName, type });
				if (tokens[j]?.value === ",") {
					j++;
					continue;
				}
				break;
			}
			while (j < tokens.length && tokens[j].value !== ";" && tokens[j].value !== "}") j++;
			if (tokens[j]?.value === ";") j++;
		}
		if (tokens[j]?.value === "}") j++;
		if (tokens[j]?.value === ";") j++;
		this.structs.set(name, { fields, size: fields.reduce((total, f) => total + f.type.size, 0) });
		return j;
	}

	parseReference(i) {
		const tokens = this.tokens;
		if (tokens[i]?.type !== "ident") return null;
		const base = tokens[i].value;
		let j = i + 1;
		const steps = [];
		for (;;) {
			if (tokens[j]?.value === "." && tokens[j + 1]?.type === "ident") {
				steps.push({ kind: "field", name: tokens[j + 1].value });
				j += 2;
				continue;
			}
			if (tokens[j]?.value === "->" && tokens[j + 1]?.type === "ident") {
				steps.push({ kind: "arrowField", name: tokens[j + 1].value });
				j += 2;
				continue;
			}
			if (tokens[j]?.value === "[" && tokens[j + 1]?.type === "number" && tokens[j + 2]?.value === "]") {
				steps.push({ kind: "index", index: tokens[j + 1].value });
				j += 3;
				continue;
			}
			break;
		}
		return { ref: { base, steps }, end: j };
	}

	resolveReference(ref) {
		const variable = this.variables.get(ref.base);
		if (variable === undefined) return null;
		let objectId = variable.objectId;
		let cellIndex = variable.cellIndex;
		for (const step of ref.steps) {
			const obj = this.objects[objectId];
			if (obj === undefined) return null;
			if (step.kind === "arrowField") {
				const ptr = obj.cells[cellIndex];
				if (!ptr || ptr.kind !== "pointer" || ptr.target === null) return null;
				objectId = ptr.target.id;
				cellIndex = ptr.target.cellIndex;
			}
			if (step.kind === "field" || step.kind === "arrowField") {
				const type = this.objects[objectId].type;
				if (type.kind !== "struct") return null;
				const fieldIndex = type.fields.findIndex((f) => f.name === step.name);
				if (fieldIndex < 0) return null;
				for (let k = 0; k < fieldIndex; k++) cellIndex += countCells(type.fields[k].type);
				continue;
			}
			if (step.kind === "index") {
				let elem = typeAtCell(obj.type, cellIndex);
				if (elem?.kind === "pointer") {
					const ptr = obj.cells[cellIndex];
					if (!ptr.target) return null;
					objectId = ptr.target.id;
					cellIndex = ptr.target.cellIndex;
					elem = typeAtCell(this.objects[objectId].type, cellIndex);
				}
				if (elem === null || elem.kind !== "scalar") return null;
				cellIndex += step.index;
			}
		}
		return { objectId, cellIndex };
	}

	parseExpression(start, stops) {
		const tokens = this.tokens;
		let j = start;
		let depth = 0;
		const slice = [];
		while (j < tokens.length) {
			const tok = tokens[j];
			if (tok.type === "punct") {
				if (tok.value === "(" || tok.value === "[" || tok.value === "{") depth++;
				else if (tok.value === ")" || tok.value === "]" || tok.value === "}") {
					if (depth === 0 && stops.includes(tok.value)) break;
					depth--;
				} else if (depth === 0 && stops.includes(tok.value)) break;
			}
			slice.push(tok);
			j++;
		}
		const expr = this.interpretExpression(slice);
		for (const tok of slice) {
			if (expr.kind !== "other" || tok.type !== "string" && tok.type !== "char") this.consumed.add(tok.index);
		}
		return { expr, end: j, tokens: slice };
	}

	interpretExpression(slice) {
		const first = slice[0];
		if (slice.length === 1) {
			if (first.type === "string") return { kind: "string", bytes: first.bytes, terminated: first.terminated };
			if (first.type === "char") return { kind: "char", byte: first.bytes[0] ?? 0 };
			if (first.type === "number") return { kind: "number", value: first.value };
			if (first.type === "ident" && first.value === "NULL") return { kind: "null" };
		}
		if (first?.type === "ident" && first.value === "malloc" && slice[1]?.value === "(" && slice[slice.length - 1]?.value === ")") {
			const alloc = this.evalAlloc(slice.slice(2, -1));
			if (alloc !== null) return { kind: "malloc", ...alloc };
		}
		if (first?.value === "&") {
			const saved = this.tokens;
			this.tokens = slice;
			const parsed = this.parseReference(1);
			this.tokens = saved;
			if (parsed && parsed.end === slice.length) return { kind: "address", ref: parsed.ref };
		}
		if (first?.value === "{") {
			const values = [];
			for (const tok of slice.slice(1, -1)) {
				if (tok.type === "number") values.push(tok.value);
				else if (tok.type === "char") values.push(tok.bytes[0] ?? 0);
			}
			return { kind: "list", values };
		}
		const saved = this.tokens;
		this.tokens = slice;
		const parsed = this.parseReference(0);
		this.tokens = saved;
		if (parsed && parsed.end === slice.length) return { kind: "ref", ref: parsed.ref };
		return { kind: "other" };
	}

	sizeofType(slice) {
		if (slice.length < 3 || slice[0]?.value !== "sizeof" || slice[1]?.value !== "(" || slice[slice.length - 1]?.value !== ")") return null;
		const saved = this.tokens;
		this.tokens = slice.slice(2, -1);
		const parsed = this.parseType(0);
		this.tokens = saved;
		if (parsed && parsed.next === slice.length - 3) return parsed.type;
		if (slice.length === 4 && slice[2].type === "ident") {
			const variable = this.variables.get(slice[2].value);
			if (variable) return this.objects[variable.objectId].type;
		}
		return null;
	}

	evalAlloc(slice) {
		if (slice.length === 1 && slice[0].type === "number") return { size: slice[0].value, type: null };
		const t = this.sizeofType(slice);
		if (t !== null) return { size: t.size, type: t };
		if (slice.length >= 5) {
			if (slice[0].type === "number" && slice[1]?.value === "*") {
				const t2 = this.sizeofType(slice.slice(2));
				if (t2 !== null) return { size: slice[0].value * t2.size, type: t2.kind === "array" ? t2.element : null };
			}
			if (slice[slice.length - 1]?.value === "*" && slice[slice.length - 2].type === "number") {
				const t2 = this.sizeofType(slice.slice(0, -2));
				if (t2 !== null) return { size: slice[slice.length - 2].value * t2.size, type: t2 };
			}
		}
		return null;
	}

	applyPointerInit(cell, expr, label) {
		if (cell.kind !== "pointer") return;
		if (expr.kind === "string") {
			const obj = this.addObject(arrayOf(CHAR_TYPE, expr.bytes.length + 1), null, "literal");
			this.fillChars(obj, 0, expr.bytes, expr.terminated);
			this.setPointer(cell, obj.id, 0);
			return;
		}
		if (expr.kind === "malloc") {
			const type = expr.type ?? arrayOf(CHAR_TYPE, Math.max(0, expr.size));
			const obj = this.addObject(type, expr.type === null && label !== null ? `${label}[]` : null, "malloc");
			this.setPointer(cell, obj.id, 0);
			return;
		}
		if (expr.kind === "address" || expr.kind === "ref") {
			const resolved = this.resolveReference(expr.ref);
			if (resolved === null) return;
			if (expr.kind === "ref") {
				const src = this.objects[resolved.objectId].cells[resolved.cellIndex];
				if (src?.kind === "pointer") {
					if (src.initialized) this.setPointer(cell, src.target?.id ?? null, src.target?.cellIndex ?? 0);
					return;
				}
			}
			this.setPointer(cell, resolved.objectId, resolved.cellIndex);
			return;
		}
		if (expr.kind === "null") this.setPointer(cell, null);
	}

	applyValueInit(obj, start, expr) {
		const cells = obj.cells;
		if (expr.kind === "string" && start < cells.length && cells[start].kind === "char") {
			this.fillChars(obj, start, expr.bytes, expr.terminated);
			return;
		}
		if (expr.kind === "list") {
			for (const [k, value] of expr.values.entries()) {
				const cell = cells[start + k];
				if (!cell || cell.kind === "pointer") continue;
				cell.value = value;
				cell.initialized = true;
				cell.isNul = value === 0 && cell.kind === "char";
			}
			return;
		}
		if (start >= cells.length) return;
		const cell = cells[start];
		if (cell.kind === "pointer") return;
		if (expr.kind === "char") {
			cell.value = expr.byte;
			cell.initialized = true;
		} else if (expr.kind === "number") {
			cell.value = expr.value;
			cell.initialized = true;
			cell.isNul = expr.value === 0 && cell.kind === "char";
		}
	}

	declare(type, name, expr) {
		if (type.kind === "array" && type.count === 0) {
			if (expr.kind === "string") type = arrayOf(type.element, expr.bytes.length + 1);
			else if (expr.kind === "list") type = arrayOf(type.element, expr.values.length);
			else type = arrayOf(type.element, 1);
		}
		if (type.kind === "pointer") {
			const cell = makeCells(type)[0];
			this.applyPointerInit(cell, expr, name);
			const obj = this.addObject(type, name, "variable");
			obj.cells[0] = cell;
			this.variables.set(name, { objectId: obj.id, cellIndex: 0 });
			return;
		}
		const obj = this.addObject(type, name, "declaration");
		this.applyValueInit(obj, 0, expr);
		this.variables.set(name, { objectId: obj.id, cellIndex: 0 });
		return obj;
	}

	parseDeclaration(i) {
		const tokens = this.tokens;
		const parsed = this.parseType(i);
		if (parsed === null) return i + 1;
		let j = parsed.next;
		const baseType = parsed.type;

		for (;;) {
			let type = baseType;
			while (tokens[j]?.type === "punct" && tokens[j].value === "*") {
				type = pointerTo(type);
				j++;
			}
			const nameTok = tokens[j];
			if (nameTok?.type !== "ident") break;
			const name = nameTok.value;
			j++;
			if (tokens[j]?.value === "[") {
				let count = 0;
				if (tokens[j + 1]?.type === "number") {
					count = tokens[j + 1].value;
					this.consumed.add(tokens[j + 1].index);
					j += 2;
				} else {
					j++;
				}
				if (tokens[j]?.value === "]") j++;
				type = arrayOf(type, count);
			}
			let expr = { kind: "other" };
			if (tokens[j]?.value === "=") {
				const res = this.parseExpression(j + 1, [";", ","]);
				expr = res.expr;
				j = res.end;
			}
			this.declare(type, name, expr);
			if (tokens[j]?.value === ",") {
				j++;
				continue;
			}
			break;
		}
		if (tokens[j]?.value === ";") j++;
		return j;
	}

	parseAssignment(i) {
		const tokens = this.tokens;
		const parsed = this.parseReference(i);
		if (parsed === null || tokens[parsed.end]?.value !== "=") return i + 1;
		const target = this.resolveReference(parsed.ref);
		const res = this.parseExpression(parsed.end + 1, [";"]);
		let j = res.end;
		if (tokens[j]?.value === ";") j++;

		if (target === null) {
			for (const tok of res.tokens) {
				if (tok.type === "string" || tok.type === "char") this.consumed.delete(tok.index);
			}
			return j;
		}
		const cell = this.objects[target.objectId].cells[target.cellIndex];
		if (cell?.kind === "pointer") this.applyPointerInit(cell, res.expr, parsed.ref.base);
		else if (cell !== undefined) this.applyValueInit(this.objects[target.objectId], target.cellIndex, res.expr);
		return j;
	}

	parseCall(i) {
		const tokens = this.tokens;
		let j = i + 2;
		let depth = 1;
		const args = [];
		let current = [];
		while (j < tokens.length && depth > 0) {
			const tok = tokens[j];
			if (tok.type === "punct") {
				if (tok.value === "(" || tok.value === "[" || tok.value === "{") depth++;
				else if (tok.value === ")" || tok.value === "]" || tok.value === "}") depth--;
				if (depth === 0) break;
				if (tok.value === "," && depth === 1) {
					args.push(current);
					current = [];
					j++;
					continue;
				}
			}
			current.push(tok);
			j++;
		}
		args.push(current);
		if (tokens[j]?.value === ")") j++;

		for (const arg of args) {
			if (arg.length === 0) continue;
			const saved = this.tokens;
			this.tokens = arg;
			const res = this.parseExpression(0, []);
			this.tokens = saved;
			if (res.expr.kind === "string") {
				const str = this.addObject(arrayOf(CHAR_TYPE, res.expr.bytes.length + 1), null, "literal");
				this.fillChars(str, 0, res.expr.bytes, res.expr.terminated);
				this.decay(str.id, 0, null);
			} else if (res.expr.kind === "ref" && res.expr.ref.steps.length === 0) {
				const variable = this.variables.get(res.expr.ref.base);
				if (variable !== undefined && this.objects[variable.objectId].type.kind === "array") {
					this.decay(variable.objectId, variable.cellIndex, res.expr.ref.base);
				}
			}
		}
		return j;
	}

	decay(objectId, cellIndex, name) {
		const obj = this.addObject(pointerTo(CHAR_TYPE), name, "decay");
		this.setPointer(obj.cells[0], objectId, cellIndex);
		return obj;
	}

	run(tokens) {
		this.tokens = tokens;
		let i = 0;
		while (i < tokens.length) {
			const t = tokens[i];
			if (t.type === "string" || t.type === "char") {
				if (!this.consumed.has(t.index)) this.addLiteral(t);
				i++;
				continue;
			}
			if (t.type !== "ident") {
				i++;
				continue;
			}
			if (t.value === "struct" && this.isStructDefinition(i)) {
				i = this.parseStructDefinition(i);
				continue;
			}
			if (this.isTypeStart(i)) {
				i = this.parseDeclaration(i);
				continue;
			}
			if (t.value !== "struct" && !CONTROL_KEYWORDS.has(t.value) && tokens[i + 1]?.type === "punct" && tokens[i + 1].value === "(") {
				i = this.parseCall(i);
				continue;
			}
			const ref = this.parseReference(i);
			if (ref !== null && ref.end > i + 1 && tokens[ref.end]?.value === "=" && tokens[ref.end + 1]?.value !== "=") {
				i = this.parseAssignment(i);
				continue;
			}
			i++;
		}
		return this.objects;
	}
}

export function parseCode(source) {
	return new Interpreter().run(tokenize(String(source ?? "")));
}
