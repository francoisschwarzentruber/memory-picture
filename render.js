/**
 * Lays out parsed memory objects as rows of typed blocks and serialises the
 * result as an SVG string.
 *
 * Block widths are proportional to their size in bytes (char = 1 unit,
 * int = 4 units, pointer = 8 units). A pointer holds an address in its block
 * and an arrow points up from its centre to the storage it references.
 */

const DEFAULT_SIZES = {
	unit: 36,
	cellHeight: 36,
	arrow: 46,
	arrowHead: 10,
	groupGap: 30,
	nameGap: 16,
	padding: 14,
};

const CONTROL_LABELS = new Map([
	[0, "\\0"],
	[7, "\\a"],
	[8, "\\b"],
	[9, "\\t"],
	[10, "\\n"],
	[11, "\\v"],
	[12, "\\f"],
	[13, "\\r"],
	[27, "\\e"],
]);

const XML_ESCAPES = new Map([
	["&", "&amp;"],
	["<", "&lt;"],
	[">", "&gt;"],
	['"', "&quot;"],
]);

function escapeXml(text) {
	return String(text).replace(/[&<>"]/g, (ch) => XML_ESCAPES.get(ch));
}

/** Printable bytes show as themselves, everything else as a C escape. */
export function displayByte(byte) {
	if (byte >= 0x20 && byte < 0x7f) return String.fromCharCode(byte);
	const label = CONTROL_LABELS.get(byte);
	if (label !== undefined) return label;
	return `\\x${byte.toString(16).padStart(2, "0")}`;
}

/** Little-endian byte decomposition, least significant byte first. */
export function toPointerBytes(address, count) {
	const bytes = [];
	for (let i = 0; i < count; i++) bytes.push((address >> (i * 8)) & 0xff);
	return bytes;
}

function cellOffset(object, cellIndex, unit) {
	let offset = 0;
	for (let k = 0; k < cellIndex && k < object.cells.length; k++) offset += object.cells[k].size * unit;
	return offset;
}

function cellCentre(object, cellIndex, unit) {
	const cell = object.cells[cellIndex] ?? object.cells[0];
	return cellOffset(object, cellIndex, unit) + (cell ? (cell.size * unit) / 2 : 0);
}

function objectAddress(object, base, stride) {
	return base + object.id * stride;
}

function targetAddress(objects, target, base, stride) {
	const obj = objects[target.id];
	if (obj === undefined) return null;
	return objectAddress(obj, base, stride) + cellOffset(obj, target.cellIndex, 1);
}

function displayCell(cell, objects, base, stride) {
	if (!cell.initialized) return "?";
	if (cell.kind === "pointer") {
		if (cell.target === null) return "0x0";
		const address = targetAddress(objects, cell.target, base, stride);
		return address === null ? "?" : `0x${address.toString(16)}`;
	}
	if (cell.kind === "char") return displayByte(cell.value);
	return String(cell.value);
}

function typeName(type) {
	if (type.kind === "struct") return `struct ${type.name ?? "?"}`;
	if (type.kind === "array") return `array of ${type.count} ${typeName(type.element)}`;
	if (type.kind === "pointer") return `pointer to ${typeName(type.target)}`;
	return type.name ?? type.kind;
}

/** Plain-language summary, used as the accessible name of the diagram. */
export function describe(objects, options = {}) {
	const base = options.baseAddress ?? 0x1000;
	const stride = options.addressStride ?? 0x40;
	return objects
		.map((obj) => {
			const bytes = obj.type.size;
			const unit = bytes === 1 ? "byte" : "bytes";
			const subject = obj.name === null ? "anonymous storage" : `the ${typeName(obj.type)} ${obj.name}`;
			const pointer = obj.cells.find((cell) => cell.kind === "pointer" && cell.target !== null);
			const address = pointer === undefined ? null : targetAddress(objects, pointer.target, base, stride);
			const suffix = address === null ? "" : ` pointing at 0x${address.toString(16)}`;
			return `${subject} occupies ${bytes} ${unit}${suffix}`;
		})
		.join("; ");
}

/**
 * Computes absolute coordinates for every block and arrow. Pure: no DOM, no strings.
 */
export function layout(objects, options = {}) {
	const s = { ...DEFAULT_SIZES, ...options.sizes };
	const base = options.baseAddress ?? 0x1000;
	const stride = options.addressStride ?? 0x40;
	const list = objects ?? [];

	if (list.length === 0) {
		return { sizes: s, groups: [], width: s.padding * 2, height: s.padding * 2 };
	}

	const edges = [];
	const incoming = new Set();
	const outgoing = new Map();
	for (const obj of list) {
		for (const [cellIndex, cell] of obj.cells.entries()) {
			if (cell.kind === "pointer" && cell.target !== null && list[cell.target.id] !== undefined) {
				const edge = {
					fromId: obj.id,
					pointerCellIndex: cellIndex,
					toId: cell.target.id,
					targetCellIndex: cell.target.cellIndex,
				};
				edges.push(edge);
				incoming.add(edge.toId);
				if (!outgoing.has(edge.fromId)) outgoing.set(edge.fromId, []);
				outgoing.get(edge.fromId).push(edge);
			}
		}
	}

	const depth = new Array(list.length).fill(0);
	for (let pass = 0; pass < list.length; pass++) {
		let changed = false;
		for (const edge of edges) {
			const next = depth[edge.fromId] + 1;
			if (next > depth[edge.toId] && next <= list.length) {
				depth[edge.toId] = next;
				changed = true;
			}
		}
		if (!changed) break;
	}
	const order = list.map((_, id) => id).sort((a, b) => depth[b] - depth[a] || a - b);

	const x = new Array(list.length).fill(null);
	const propagate = (id, startX) => {
		x[id] = startX;
		const queue = [id];
		while (queue.length > 0) {
			const from = queue.shift();
			for (const edge of outgoing.get(from) ?? []) {
				if (x[edge.toId] !== null) continue;
				x[edge.toId] = x[from] + cellCentre(list[from], edge.pointerCellIndex, s.unit) - cellCentre(list[edge.toId], edge.targetCellIndex, s.unit);
				queue.push(edge.toId);
			}
		}
	};
	for (const id of order) if (!incoming.has(id)) propagate(id, 0);
	for (const id of order) if (x[id] === null) propagate(id, 0);

	const shift = s.padding - Math.min(...x);
	const rowX = x.map((value) => value + shift);
	const rowY = new Array(list.length).fill(0);
	const groups = [];

	const rowGap = s.arrow + s.nameGap;
	let y = s.padding;
	let width = 0;
	let bottom = y;

	for (const id of order) {
		const obj = list[id];
		const x0 = rowX[id];
		const rowWidth = obj.cells.reduce((total, cell) => total + cell.size, 0) * s.unit;
		const hasIncoming = incoming.has(id);
		const labelAbove = obj.name !== null && !hasIncoming && obj.origin === "declaration" && obj.cells.length === 1 && obj.cells[0].kind === "char";
		const labelBelow = obj.name !== null && !hasIncoming && !labelAbove;
		const top = y + (labelAbove ? s.nameGap : 0);
		rowY[id] = top;

		let offset = 0;
		const cells = obj.cells.map((cell, cellIndex) => {
			const cellX = x0 + offset;
			const result = {
				cell,
				x: cellX,
				y: top,
				width: cell.size * s.unit,
				height: s.cellHeight,
				address: objectAddress(obj, base, stride) + cellOffset(obj, cellIndex, 1),
				text: displayCell(cell, list, base, stride),
				isNul: cell.isNul,
			};
			offset += result.width;
			return result;
		});

		const name = obj.origin === "decay" && obj.name !== null ? `&${obj.name}[0]` : obj.name;
		groups.push({
			index: id,
			object: obj,
			x: x0,
			y: top,
			width: rowWidth,
			height: s.cellHeight,
			cells,
			arrows: [],
			name,
			labelAbove,
			labelBelow,
			labelBaseline: y + s.nameGap,
			nameBaseline: top + s.cellHeight + s.nameGap,
		});

		width = Math.max(width, x0 + rowWidth);
		bottom = Math.max(bottom, top + s.cellHeight + (labelBelow || labelAbove ? s.nameGap : 0));
		y = top + s.cellHeight + rowGap;
	}

	for (const edge of edges) {
		const from = groups.find((g) => g.index === edge.fromId);
		const to = groups.find((g) => g.index === edge.toId);
		if (!from || !to) continue;
		from.arrows.push({
			cx: rowX[edge.fromId] + cellCentre(list[edge.fromId], edge.pointerCellIndex, s.unit),
			tipY: to.y + s.cellHeight,
			tailY: from.y,
			toId: edge.toId,
			toCellIndex: edge.targetCellIndex,
		});
	}

	return {
		sizes: s,
		groups,
		width: width + s.padding,
		height: bottom + s.padding,
	};
}

function rect(x, y, w, h, className) {
	return `<rect class="${className}" x="${x}" y="${y}" width="${w}" height="${h}"></rect>`;
}

function label(x, y, content, className, anchor) {
	const position = anchor === undefined ? "" : ` text-anchor="${anchor}"`;
	return `<text class="${className}" x="${x}" y="${y}"${position}>${escapeXml(content)}</text>`;
}

/**
 * @param {ReturnType<typeof import("./parse.js").parseCode>} objects
 * @param {{baseAddress?: number, addressStride?: number, sizes?: object}} [options]
 * @returns {string} an `<svg>` element, or "" when there is nothing to draw
 */
export function renderSVG(objects, options = {}) {
	if (!objects || objects.length === 0) return "";

	const base = options.baseAddress ?? 0x1000;
	const stride = options.addressStride ?? 0x40;
	const plan = layout(objects, options);
	const s = plan.sizes;

	const out = [
		`<svg xmlns="http://www.w3.org/2000/svg" width="${plan.width}" height="${plan.height}"` +
			` viewBox="0 0 ${plan.width} ${plan.height}" role="img" aria-label="${escapeXml(describe(objects, { baseAddress: base, addressStride: stride }))}">`,
	];

	for (const group of plan.groups) {
		out.push(`<g class="mp-group">`);

		if (group.labelAbove) {
			out.push(label(group.x, group.labelBaseline, group.name, "mp-label"));
		}

		for (const cell of group.cells) {
			const classes = ["mp-cell", `mp-cell--${cell.cell.kind}`];
			if (cell.isNul) classes.push("mp-cell--nul");
			out.push(`<g class="${classes.join(" ")}">`);
			out.push(rect(cell.x, cell.y, cell.width, cell.height, "mp-slot"));
			out.push(
				label(
					cell.x + cell.width / 2,
					cell.y + cell.height / 2,
					cell.text,
					cell.cell.kind === "pointer" ? "mp-glyph mp-glyph--hex" : "mp-glyph",
					"middle",
				),
			);
			if (cell.cell.kind === "pointer" && cell.cell.target !== null) {
				const target = objects[cell.cell.target.id];
				const address = targetAddress(objects, cell.cell.target, base, stride);
				if (target !== undefined && address !== null) {
					out.push(`<title>${escapeXml(`points at 0x${address.toString(16)}`)}</title>`);
				}
			}
			out.push("</g>");
		}

		if (group.labelBelow) {
			out.push(label(group.x + group.width / 2, group.nameBaseline, group.name, "mp-name", "middle"));
		}

		for (const arrow of group.arrows) {
			const h = s.arrowHead;
			out.push(
				`<g class="mp-arrow">` +
					`<path d="M ${arrow.cx} ${arrow.tipY} V ${arrow.tailY} M ${arrow.cx - h} ${arrow.tipY + h} L ${arrow.cx} ${arrow.tipY} L ${arrow.cx + h} ${arrow.tipY + h}"></path>` +
					`</g>`,
			);
		}

		out.push("</g>");
	}

	out.push("</svg>");
	return out.join("");
}
