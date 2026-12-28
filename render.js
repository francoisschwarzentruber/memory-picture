/**
 * Lays out parsed memory objects as rows of typed blocks and serialises the
 * result as an SVG string.
 *
 * Block widths are proportional to their size in bytes (char = 1 unit,
 * int = 4 units, pointer = 8 units). Names sit to the left of their row,
 * vertically centred on the block. Independent pointer graphs occupy separate
 * horizontal bands so arrows never cross unrelated rows or each other.
 */

const DEFAULT_SIZES = {
	unit: 36,
	cellHeight: 48,
	arrow: 46,
	arrowHead: 10,
	groupGap: 30,
	nameGap: 16,
	fieldGap: 18,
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

function rowWidth(object, unit) {
	return object.cells.reduce((total, cell) => total + cell.size, 0) * unit;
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

function labelWidth(name) {
	return name.length * 9 + 4;
}

function fieldText(field) {
	return `.${field}`;
}

function fieldFits(field, width) {
	return field !== null && fieldText(field).length * 6.6 <= width / 2 - 10;
}

function addressFontSize(address, width) {
	return Math.min(9, Math.max(5, (width - 4) / (address.length * 0.62)));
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
	const outgoing = new Map();
	const incoming = new Map();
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
				if (!outgoing.has(edge.fromId)) outgoing.set(edge.fromId, []);
				outgoing.get(edge.fromId).push(edge);
				incoming.set(edge.toId, (incoming.get(edge.toId) ?? 0) + 1);
			}
		}
	}

	const parent = list.map((_, i) => i);
	const find = (a) => {
		while (parent[a] !== a) {
			parent[a] = parent[parent[a]];
			a = parent[a];
		}
		return a;
	};
	for (const edge of edges) {
		const a = find(edge.fromId);
		const b = find(edge.toId);
		if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
	}

	const componentsByRoot = new Map();
	for (const id of list.map((_, i) => i)) {
		const root = find(id);
		if (!componentsByRoot.has(root)) componentsByRoot.set(root, []);
		componentsByRoot.get(root).push(id);
	}

	const components = [];
	let maxDepth = 0;

	for (const ids of componentsByRoot.values()) {
		const roots = ids.filter((id) => !incoming.has(id));
		if (roots.length === 0) roots.push(ids[0]);

		const depth = new Map();
		const children = new Map();
		const treeEdges = [];
		const treeEdgeSet = new Set();
		const extraEdges = [];
		const visited = new Set(roots);
		const queue = [...roots];
		for (const root of roots) depth.set(root, 0);

		while (queue.length > 0) {
			const from = queue.shift();
			for (const edge of outgoing.get(from) ?? []) {
				if (!children.has(from)) children.set(from, []);
				if (!visited.has(edge.toId)) {
					visited.add(edge.toId);
					depth.set(edge.toId, depth.get(from) + 1);
					children.get(from).push(edge);
					treeEdges.push(edge);
					treeEdgeSet.add(edge);
					queue.push(edge.toId);
				} else {
					extraEdges.push(edge);
				}
			}
		}
		for (const id of ids) {
			if (!visited.has(id)) {
				depth.set(id, 0);
				roots.push(id);
			}
		}

		const x = new Map();
		const propagate = (id) => {
			const q = [id];
			while (q.length > 0) {
				const from = q.shift();
				for (const edge of children.get(from) ?? []) {
					if (x.has(edge.toId)) continue;
					x.set(edge.toId, x.get(from) + cellCentre(list[from], edge.pointerCellIndex, s.unit) - cellCentre(list[edge.toId], edge.targetCellIndex, s.unit));
					q.push(edge.toId);
				}
			}
		};
		for (const root of roots) {
			if (!x.has(root)) {
				x.set(root, 0);
				propagate(root);
			}
		}
		for (const id of ids) {
			if (!x.has(id)) {
				x.set(id, 0);
				propagate(id);
			}
		}

		const shiftSubtree = (id, dx) => {
			x.set(id, x.get(id) + dx);
			for (const edge of children.get(id) ?? []) shiftSubtree(edge.toId, dx);
		};
		const levels = [...new Set(ids.map((id) => depth.get(id)))].sort((a, b) => a - b);
		for (const level of levels) {
			const band = ids.filter((id) => depth.get(id) === level).sort((a, b) => x.get(a) - x.get(b));
			let boundary = -Infinity;
			for (const id of band) {
				if (x.get(id) < boundary) shiftSubtree(id, boundary - x.get(id));
				boundary = x.get(id) + rowWidth(list[id], s.unit) + s.groupGap / 2;
			}
		}

		for (const id of ids) maxDepth = Math.max(maxDepth, depth.get(id));
		components.push({ ids, depth, x, edges: [...treeEdges, ...extraEdges], treeEdgeSet });
	}

	components.sort((a, b) => Math.min(...a.ids) - Math.min(...b.ids));

	let cursor = s.padding;
	for (const comp of components) {
		const rowMinX = Math.min(...comp.ids.map((id) => comp.x.get(id)));
		const rowMaxRight = Math.max(...comp.ids.map((id) => comp.x.get(id) + rowWidth(list[id], s.unit)));
		const named = comp.ids.filter((id) => list[id].name !== null);
		const extraLeft = named.length === 0 ? 0 : Math.max(...named.map((id) => labelWidth(list[id].name))) + s.nameGap;
		comp.originX = cursor + extraLeft - rowMinX;
		comp.gutterX = comp.originX + rowMaxRight + s.groupGap / 2;
		cursor = comp.originX + rowMaxRight + s.groupGap;
	}

	const rowGap = s.arrow + s.nameGap;
	const bandY = (depth) => s.padding + (maxDepth - depth) * (s.cellHeight + rowGap);
	const canvasWidth = cursor - s.groupGap + s.padding;

	const groups = [];
	const byId = new Map();
	for (const comp of components) {
		for (const id of [...comp.ids].sort((a, b) => comp.depth.get(b) - comp.depth.get(a) || a - b)) {
			const obj = list[id];
			const x0 = comp.x.get(id) + comp.originX;
			const top = bandY(comp.depth.get(id));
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
					addressText: `0x${(objectAddress(obj, base, stride) + cellOffset(obj, cellIndex, 1)).toString(16)}`,
					field: cell.field ?? null,
					isNul: cell.isNul,
				};
				offset += result.width;
				return result;
			});
			const name = obj.origin === "decay" && obj.name !== null ? `&${obj.name}[0]` : obj.name;
			const group = {
				index: id,
				object: obj,
				x: x0,
				y: top,
				width: rowWidth(obj, s.unit),
				height: s.cellHeight,
				depth: comp.depth.get(id),
				cells,
				arrows: [],
				name,
				labelX: name === null ? null : x0 - s.nameGap,
				labelY: name === null ? null : top + s.cellHeight / 2 + 5,
			};
			groups.push(group);
			byId.set(id, group);
		}
	}

	const gapIndex = new Map();
	const gapOffset = (key) => {
		const n = gapIndex.get(key) ?? 0;
		gapIndex.set(key, n + 1);
		return n;
	};

	for (const comp of components) {
		for (const edge of comp.edges) {
			const from = byId.get(edge.fromId);
			const to = byId.get(edge.toId);
			if (!from || !to) continue;
			const tailX = from.x + cellCentre(from.object, edge.pointerCellIndex, s.unit);
			const tailY = from.y;
			const targetCell = to.cells[edge.targetCellIndex] ?? to.cells[0];
			let tipX = to.x + cellCentre(to.object, edge.targetCellIndex, s.unit);
			const tipY = to.y + s.cellHeight;
			const slot = gapOffset(`${from.depth}-${to.depth}`);
			if (!comp.treeEdgeSet.has(edge) && targetCell !== undefined) {
				const offset = (slot % 2 === 0 ? 1 : -1) * Math.min(8, targetCell.width / 4);
				tipX = Math.max(targetCell.x + 4, Math.min(targetCell.x + targetCell.width - 4, tipX + offset));
			}
			const adjacent = to.depth === from.depth + 1;
			const h = s.arrowHead;

			let path;
			if (Math.abs(tailX - tipX) < 0.5 && adjacent) {
				path = `M ${tipX} ${tipY} V ${tailY}`;
			} else if (adjacent) {
				const channel = (tipY + tailY) / 2 + (slot % 3 - 1) * 6;
				path = `M ${tailX} ${tailY} V ${channel} H ${tipX} V ${tipY}`;
			} else {
				const upper = tipY + 8 + (slot % 3) * 6;
				const lower = tailY - 8 - (slot % 3) * 6;
				path = `M ${tailX} ${tailY} V ${lower} H ${comp.gutterX} V ${upper} H ${tipX} V ${tipY}`;
			}
			path += ` M ${tipX - h} ${tipY + h} L ${tipX} ${tipY} L ${tipX + h} ${tipY + h}`;

			from.arrows.push({
				tailX,
				tailY,
				tipX,
				tipY,
				toId: edge.toId,
				toCellIndex: edge.targetCellIndex,
				path,
			});
		}
	}

	return {
		sizes: s,
		groups,
		width: canvasWidth,
		height: bandY(0) + s.cellHeight + s.padding + s.fieldGap,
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

	const out = [
		`<svg xmlns="http://www.w3.org/2000/svg" width="${plan.width}" height="${plan.height}"` +
			` viewBox="0 0 ${plan.width} ${plan.height}" role="img" aria-label="${escapeXml(describe(objects, { baseAddress: base, addressStride: stride }))}">`,
	];

	for (const group of plan.groups) {
		out.push(`<g class="mp-group">`);

		if (group.name !== null) {
			out.push(label(group.labelX, group.labelY, group.name, "mp-name", "end"));
		}

		for (const cell of group.cells) {
			const classes = ["mp-cell", `mp-cell--${cell.cell.kind}`];
			if (cell.isNul) classes.push("mp-cell--nul");
			out.push(`<g class="${classes.join(" ")}">`);
			out.push(rect(cell.x, cell.y, cell.width, cell.height, "mp-slot"));
			out.push(
				`<text class="mp-address" x="${cell.x + 3}" y="${cell.y + 13}" style="font-size:${addressFontSize(cell.addressText, cell.width)}px">${escapeXml(cell.addressText)}</text>`,
			);
			out.push(
				label(
					cell.x + cell.width / 2,
					cell.y + cell.height - 12,
					cell.text,
					cell.cell.kind === "pointer" ? "mp-glyph mp-glyph--hex" : "mp-glyph",
					"middle",
				),
			);
			if (fieldFits(cell.field, cell.width)) {
				out.push(label(cell.x + 6, cell.y + cell.height + 14, fieldText(cell.field), "mp-field", "start"));
			}
			if (cell.cell.kind === "pointer" && cell.cell.target !== null) {
				const target = objects[cell.cell.target.id];
				const address = targetAddress(objects, cell.cell.target, base, stride);
				if (target !== undefined && address !== null) {
					out.push(`<title>${escapeXml(`points at 0x${address.toString(16)}`)}</title>`);
				}
			}
			out.push("</g>");
		}

		for (const arrow of group.arrows) {
			out.push(`<g class="mp-arrow"><path d="${arrow.path}"></path></g>`);
		}

		out.push("</g>");
	}

	out.push("</svg>");
	return out.join("");
}
