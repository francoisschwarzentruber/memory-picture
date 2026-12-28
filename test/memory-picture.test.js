import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseCode } from "../parse.js";
import { describe as describeBlocks, displayByte, layout, renderSVG, toPointerBytes } from "../render.js";

const ascii = (text) => [...text].map((ch) => ch.codePointAt(0));

describe("parseCode", () => {
	it("allocates a string literal and a pointer bound to its identifier", () => {
		const [literal, pointer] = parseCode('char* s = "Bonjour";');
		assert.equal(pointer.type.kind, "pointer");
		assert.equal(pointer.type.size, 8);
		assert.equal(pointer.name, "s");
		assert.equal(pointer.cells.length, 1);
		assert.deepEqual(pointer.cells[0].target, { id: literal.id, cellIndex: 0 });

		assert.equal(literal.type.kind, "array");
		assert.equal(literal.type.element.name, "char");
		assert.deepEqual(literal.cells.map((c) => c.value), [...ascii("Bonjour"), 0]);
		assert.equal(literal.cells.at(-1).isNul, true);
	});

	it("keeps an array declaration as contiguous storage, not a pointer", () => {
		const [array] = parseCode('char greeting[8] = "salut";');
		assert.equal(array.type.kind, "array");
		assert.equal(array.name, "greeting");
		assert.equal(array.type.count, 8);
		assert.equal(array.cells.length, 8);
		assert.ok(array.cells.every((c) => c.kind === "char" && c.size === 1));
		assert.deepEqual(array.cells.map((c) => c.value), [...ascii("salut"), 0, null, null]);
	});

	it("infers the size of an unsized char array from its initializer", () => {
		const [array] = parseCode('char s[] = "ab";');
		assert.equal(array.type.count, 3);
		assert.deepEqual(array.cells.map((c) => c.value), [97, 98, 0]);
	});

	it("represents an int array as 4-byte int blocks with the written values", () => {
		const [array] = parseCode("int a[3];\na[0] = 9;\na[1] = 80;\na[2] = 101;");
		assert.equal(array.name, "a");
		assert.equal(array.type.kind, "array");
		assert.equal(array.type.size, 12);
		assert.deepEqual(array.cells.map((c) => [c.kind, c.size, c.value]), [
			["int", 4, 9],
			["int", 4, 80],
			["int", 4, 101],
		]);
	});

	it("does not degrade an array to a pointer outside of a call", () => {
		const objects = parseCode("int a[3];\na[0] = 9;\nchar* p = a;");
		assert.equal(objects[0].type.kind, "array");
		assert.equal(objects[1].type.kind, "pointer");
		assert.deepEqual(objects[1].cells[0].target, { id: 0, cellIndex: 0 });
	});

	it("decays an array into a pointer when passed in a call", () => {
		const [array, decay] = parseCode("int a[3];\nfoo(a);");
		assert.equal(array.type.kind, "array");
		assert.equal(array.type.size, 12);
		assert.equal(decay.origin, "decay");
		assert.equal(decay.type.size, 8);
		assert.equal(decay.name, "a");
		assert.deepEqual(decay.cells[0].target, { id: 0, cellIndex: 0 });
	});

	it("leaves unbound literals anonymous", () => {
		const [block] = parseCode('puts("done");');
		assert.equal(block.name, null);
		assert.deepEqual(block.cells.map((c) => c.value), [...ascii("done"), 0]);
	});

	it("does not carry a binding across statements", () => {
		const [literal, pointer, second] = parseCode('char* s = "a";\nputs("b");');
		assert.equal(pointer.name, "s");
		assert.equal(second.name, null);
		assert.deepEqual(literal.cells.map((c) => c.value), [...ascii("a"), 0]);
	});

	it("truncates a character constant to a single byte", () => {
		const [block] = parseCode("char c = 'B';");
		assert.equal(block.cells.length, 1);
		assert.equal(block.cells[0].size, 1);
		assert.equal(block.cells[0].value, 66);
	});

	it("lays out a struct as typed field blocks and connects its pointer", () => {
		const [obj, chars] = parseCode(`
struct string {
     int length;
     char* s;
}
struct string obj;
obj.length = 3;
obj.s = malloc(4);
obj.s[0] = 'B';
obj.s[1] = 'o';
obj.s[2] = 'n';
obj.s[3] = '\\n';`);
		assert.equal(obj.name, "obj");
		assert.equal(obj.type.kind, "struct");
		assert.equal(obj.type.size, 12);
		assert.deepEqual(obj.cells.map((c) => [c.kind, c.size, c.field]), [
			["int", 4, "length"],
			["pointer", 8, "s"],
		]);
		assert.equal(obj.cells[0].value, 3);
		assert.deepEqual(obj.cells[1].target, { id: chars.id, cellIndex: 0 });
		assert.equal(chars.name, null);
		assert.deepEqual(chars.cells.map((c) => c.value), [66, 111, 110, 10]);
	});

	it("handles a pointer to a struct as in the README sketch", () => {
		const [struct, p, chars] = parseCode(`
struct string { int length; char* s; };
struct string* s = malloc(sizeof(struct string));
s->length = 3;
s->s = malloc(4);
s->s[0] = 'B';`);
		assert.equal(p.name, "s");
		assert.equal(p.type.size, 8);
		assert.deepEqual(p.cells[0].target, { id: struct.id, cellIndex: 0 });
		assert.equal(struct.type.kind, "struct");
		assert.equal(struct.cells[0].value, 3);
		assert.deepEqual(struct.cells[1].target, { id: chars.id, cellIndex: 0 });
		assert.equal(chars.cells[0].value, 66);
	});

	it("points at the right element for &a[1]", () => {
		const [array, pointer] = parseCode("int a[3];\nint* p = &a[1];");
		assert.deepEqual(pointer.cells[0].target, { id: array.id, cellIndex: 1 });
	});

	it("is not fooled by comparison operators", () => {
		const objects = parseCode('if (x == "a") y = "b";');
		assert.deepEqual(objects.map((o) => o.cells.map((c) => c.value)), [[...ascii("a"), 0], [...ascii("b"), 0]]);
	});

	it("decodes escapes", () => {
		const [literal] = parseCode('char* s = "a\\tb\\n\\\\c\\"d\\0e\\x41f\\101g";');
		assert.deepEqual(literal.cells.map((c) => c.value), [
			97, 9, 98, 10, 92, 99, 34, 100, 0, 101, 0x41, 102, 0o101, 103, 0,
		]);
	});

	it("encodes non-ASCII source as UTF-8", () => {
		const [literal] = parseCode('char* s = "é";');
		assert.deepEqual(literal.cells.map((c) => c.value), [0xc3, 0xa9, 0]);
	});

	it("ignores literals inside line comments", () => {
		assert.deepEqual(parseCode('// char* s = "a";\nchar* t = "b";'), parseCode('char* t = "b";'));
	});

	it("ignores literals inside block comments", () => {
		assert.deepEqual(parseCode('/* "a" */ "b"'), parseCode('"b"'));
	});

	it("ignores literals in preprocessor directives", () => {
		assert.deepEqual(parseCode('#include "stdio.h"\n"a"'), parseCode('"a"'));
	});

	it("keeps scanning after an unterminated literal", () => {
		const [first, second, pointer] = parseCode('"oops\nchar* s = "ok";');
		assert.deepEqual(first.cells.map((c) => c.value), [...ascii("oops"), null]);
		assert.deepEqual(pointer.cells[0].target, { id: second.id, cellIndex: 0 });
		assert.deepEqual(second.cells.map((c) => c.value), [...ascii("ok"), 0]);
	});

	it("allocates a 4-byte block for a scalar int declaration", () => {
		const [block] = parseCode("int x = 1 + 2;");
		assert.equal(block.name, "x");
		assert.equal(block.cells.length, 1);
		assert.equal(block.cells[0].size, 4);
		assert.equal(block.cells[0].initialized, false);
	});

	it("returns nothing for code without literals or declarations", () => {
		assert.deepEqual(parseCode("foo();"), []);
		assert.deepEqual(parseCode(""), []);
		assert.deepEqual(parseCode(undefined), []);
	});
});

describe("displayByte", () => {
	it("shows printable ASCII verbatim", () => {
		assert.equal(displayByte(66), "B");
		assert.equal(displayByte(32), " ");
		assert.equal(displayByte(126), "~");
	});

	it("names the common control codes", () => {
		assert.equal(displayByte(0), "\\0");
		assert.equal(displayByte(10), "\\n");
		assert.equal(displayByte(9), "\\t");
	});

	it("hex-escapes everything else", () => {
		assert.equal(displayByte(0x01), "\\x01");
		assert.equal(displayByte(0xff), "\\xff");
	});
});

describe("toPointerBytes", () => {
	it("decomposes little-endian", () => {
		assert.deepEqual(toPointerBytes(0x1234, 4), [0x34, 0x12, 0, 0]);
	});
});

describe("layout", () => {
	it("sizes blocks proportionally to their byte width", () => {
		const plan = layout(parseCode("int a[3];\na[0] = 9;"));
		const [group] = plan.groups;
		assert.deepEqual(group.cells.map((c) => c.width), [144, 144, 144]);
		assert.equal(group.cells[0].x, group.x);
		assert.equal(group.cells[1].x, group.x + 144);
		assert.equal(group.cells[2].x, group.x + 288);
		assert.equal(group.labelX, group.x - plan.sizes.nameGap);
		assert.equal(group.labelY, group.y + plan.sizes.cellHeight / 2 + 5);
	});

	it("draws a pointer as a single 8-byte block with its target address", () => {
		const plan = layout(parseCode('char* s = "Bonjour";'));
		const [group] = plan.groups.filter((g) => g.name === "s");
		assert.equal(group.cells.length, 1);
		assert.equal(group.cells[0].width, 8 * plan.sizes.unit);
		assert.equal(group.cells[0].cell.kind, "pointer");
		assert.equal(group.cells[0].text, "0x1000");
	});

	it("keeps the arrow vertical between the pointer centre and the first byte", () => {
		const plan = layout(parseCode('char* s = "Bonjour";'));
		const pointer = plan.groups.find((g) => g.name === "s");
		const literal = plan.groups.find((g) => g.name === null);
		const [arrow] = pointer.arrows;
		const centre = pointer.cells[0].x + pointer.cells[0].width / 2;
		assert.equal(arrow.tailX, centre);
		assert.equal(arrow.tipX, literal.cells[0].x + literal.cells[0].width / 2);
		assert.equal(arrow.tipX, centre);
		assert.equal(arrow.tipY, literal.y + plan.sizes.cellHeight);
		assert.equal(arrow.tailY, pointer.y);
		assert.equal(arrow.path, `M ${centre} ${arrow.tipY} V ${arrow.tailY} M ${centre - plan.sizes.arrowHead} ${arrow.tipY + plan.sizes.arrowHead} L ${centre} ${arrow.tipY} L ${centre + plan.sizes.arrowHead} ${arrow.tipY + plan.sizes.arrowHead}`);
	});

	it("puts pointees above their pointers", () => {
		const plan = layout(parseCode('char* s = "a";'));
		assert.equal(plan.groups[0].name, null);
		assert.equal(plan.groups[1].name, "s");
	});

	it("aligns a struct field's pointer with the storage it references", () => {
		const plan = layout(parseCode(`
struct string { int length; char* s; }
struct string obj;
obj.length = 3;
obj.s = malloc(4);
obj.s[0] = 'B';`));
		const [chars, struct] = plan.groups;
		const [arrow] = struct.arrows;
		assert.equal(arrow.tailX, struct.cells[1].x + struct.cells[1].width / 2);
		assert.equal(arrow.tipX, chars.cells[0].x + chars.cells[0].width / 2);
		assert.equal(arrow.tailX, arrow.tipX);
		assert.equal(chars.y + chars.height, arrow.tipY);
	});

	it("keeps every group inside the canvas", () => {
		const plan = layout(parseCode('char* s = "a"; char t[] = "Bonjour"; puts("z");'));
		for (const group of plan.groups) {
			assert.ok(group.x >= 0, "row starts on the canvas");
			assert.ok(group.x + group.width <= plan.width, "row fits");
		}
	});

	it("grows to fit the widest group", () => {
		const plan = layout(parseCode("int a[3];"));
		const narrow = layout(parseCode("int a[1];"));
		assert.ok(plan.width > narrow.width);
	});

	it("skips the pointer and arrow for arrays and character constants", () => {
		assert.equal(layout(parseCode("int a[3];")).groups[0].arrows.length, 0);
		const [char] = layout(parseCode("char c = 'B';")).groups;
		assert.equal(char.arrows.length, 0);
		const { nameGap, cellHeight } = layout(parseCode("int a[3];")).sizes;
		assert.equal(char.labelX, char.x - nameGap);
		assert.equal(char.labelY, char.y + cellHeight / 2 + 5);
	});

	it("places independent pointer graphs side by side with non-overlapping arrows", () => {
		const plan = layout(parseCode('char* s = "Bonjour";\nchar* t = "ab";'));
		const arrows = plan.groups.flatMap((g) => g.arrows);
		assert.equal(arrows.length, 2);
		assert.equal(arrows[0].tipX, arrows[0].tailX);
		assert.equal(arrows[1].tipX, arrows[1].tailX);
		assert.ok(Math.abs(arrows[0].tipX - arrows[1].tipX) > 36 * 2);
		for (const arrow of arrows) {
			assert.ok(arrow.path.includes(`M ${arrow.tipX} ${arrow.tipY} V ${arrow.tailY}`));
		}
	});

	it("returns an empty plan for empty input", () => {
		const plan = layout([]);
		assert.equal(plan.groups.length, 0);
	});
});

describe("renderSVG", () => {
	it("renders nothing when there is no literal or declaration", () => {
		assert.equal(renderSVG([]), "");
	});

	it("emits a well-formed svg element", () => {
		const svg = renderSVG(parseCode('char* s = "Bonjour";'));
		assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="\d+" height="\d+"/);
		assert.match(svg, /<\/svg>$/);
		assert.equal((svg.match(/<svg /g) ?? []).length, 1);
	});

	it("closes every element it opens, since svg is parsed as html", () => {
		const svg = renderSVG(parseCode("char* s = \"Bonjour\"; char c = 'x';"));
		const opens = svg.match(/<(?!\/)([a-zA-Z]+)/g) ?? [];
		const closes = svg.match(/<\/[a-zA-Z]+>/g) ?? [];
		assert.equal(opens.length, closes.length);
		assert.ok(!/<(rect|path|text|title|svg|g)\b[^>]*\/>/.test(svg), "no self-closing tags");
	});

	it("escapes xml-significant characters", () => {
		const svg = renderSVG(parseCode('char* s = "<a&b>";'));
		const glyphs = [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((match) => match[1]);
		assert.deepEqual(glyphs.slice(0, 12), ["0x1000", "&lt;", "0x1001", "a", "0x1002", "&amp;", "0x1003", "b", "0x1004", "&gt;", "0x1005", "\\0"]);
	});

	it("marks the terminating NUL cell", () => {
		const svg = renderSVG(parseCode('char* s = "ab";'));
		assert.equal((svg.match(/mp-cell--nul/g) ?? []).length, 1);
	});

	it("renders the pointer as one 8-byte block holding the address", () => {
		const svg = renderSVG(parseCode('char* s = "Bonjour";'), { baseAddress: 0x4000 });
		assert.equal((svg.match(/mp-cell--pointer/g) ?? []).length, 1);
		assert.equal((svg.match(/mp-arrow/g) ?? []).length, 1);
		assert.ok(svg.includes(">0x4000</text>"), "address shown inside the pointer block");
		assert.ok(svg.includes(">s</text>"));
		assert.ok(svg.includes("points at 0x4000"));
	});

	it("renders an int array as 4-byte blocks with no pointer", () => {
		const svg = renderSVG(parseCode("int a[3];\na[0] = 9;\na[1] = 80;\na[2] = 101;"));
		assert.equal((svg.match(/mp-arrow/g) ?? []).length, 0);
		assert.equal((svg.match(/mp-cell--pointer/g) ?? []).length, 0);
		const glyphs = [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
		assert.deepEqual(glyphs, ["a", "0x1000", "9", "0x1004", "80", "0x1008", "101"]);
		const blocks = [...svg.matchAll(/<g class="mp-cell mp-cell--int"><rect[^>]*width="(\d+)"/g)].map((m) => m[1]);
		assert.deepEqual(blocks, ["144", "144", "144"]);
	});

	it("draws the struct pointer to the contiguous char row", () => {
		const svg = renderSVG(parseCode(`
struct string { int length; char* s; }
struct string obj;
obj.length = 3;
obj.s = malloc(4);
obj.s[0] = 'B';
obj.s[1] = 'o';
obj.s[2] = 'n';
obj.s[3] = '\\n';`));
		const glyphs = [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
		assert.deepEqual(glyphs, [
			"0x1040", "B", "0x1041", "o", "0x1042", "n", "0x1043", "\\n",
			"obj", "0x1000", "3", ".length", "0x1004", "0x1040", ".s",
		]);
		assert.equal((svg.match(/mp-arrow/g) ?? []).length, 1);
	});

	it("shows addresses at the top of cells", () => {
		const svg = renderSVG(parseCode("int a[2];"));
		const addresses = [...svg.matchAll(/<text class="mp-address"[^>]*y="(\d+)"[^>]*>([^<]*)<\/text>/g)];
		assert.deepEqual(addresses.map((m) => m[2]), ["0x1000", "0x1004"]);
		const glyphs = [...svg.matchAll(/<text class="mp-glyph"[^>]*y="(\d+)"/g)].map((m) => Number(m[1]));
		assert.ok(addresses.every((m) => Number(m[1]) < glyphs[0]));
	});

	it("adds struct field names below cells only when they fit", () => {
		const svg = renderSVG(parseCode("struct pair { int first; int second; }\nstruct pair p;"));
		const fields = [...svg.matchAll(/<text class="mp-field"[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
		assert.deepEqual(fields, [".first", ".second"]);
		const narrow = renderSVG(parseCode("struct blob { char tag[3]; int n; }\nstruct blob b;"));
		const narrowFields = [...narrow.matchAll(/<text class="mp-field"[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
		assert.deepEqual(narrowFields, [".n"]);
	});

	it("describes itself for assistive technology", () => {
		const svg = renderSVG(parseCode('char* s = "Bonjour";'));
		assert.ok(svg.includes('role="img"'));
		assert.ok(svg.includes('aria-label="'));
		assert.ok(svg.includes("the pointer to char s occupies 8 bytes pointing at 0x1000"));
	});
});

describe("describe", () => {
	it("uses the singular for a single byte", () => {
		assert.equal(describeBlocks(parseCode("char c = 'B';")), "the char c occupies 1 byte");
	});

	it("names anonymous literals", () => {
		assert.equal(describeBlocks(parseCode('puts("a");')), "anonymous storage occupies 2 bytes; anonymous storage occupies 8 bytes pointing at 0x1000");
	});
});
