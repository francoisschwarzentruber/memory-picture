/**
 * Turns parsed literals into a stack of memory diagrams and serialises the
 * result as an SVG string.
 *
 * Every literal becomes a row of one-byte cells. A literal that was assigned
 * to a named variable also gets a pointer slot drawn underneath, connected to
 * the *first* byte by an arrow, mirroring the sketch in the README.
 */

const DEFAULT_SIZES = {
	cell: 36,
	cellHeight: 36,
	pointerCell: 26,
	pointerCellHeight: 26,
	arrow: 46,
	arrowHead: 10,
	groupGap: 30,
	nameGap: 16,
	padding: 14,
	pointerBytes: 4,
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

/** Plain-language summary, used as the accessible name of the diagram. */
export function describe(blocks) {
	return blocks
		.map((block) => {
			const isChar = block.kind === "char";
			const bytes = block.bytes.length;
			const unit = bytes === 1 ? "byte" : "bytes";
			const what = block.isArray ? "contiguous array storage" : isChar ? "character constant" : "string with terminating NUL";
			const subject =
				block.name === null ? "an anonymous literal" : block.isArray ? `the array ${block.name}` : `the value bound to ${block.name}`;
			return `${subject} occupies ${bytes} ${unit} (${what})`;
		})
		.join("; ");
}

/**
 * Computes absolute coordinates for every group. Pure: no DOM, no strings.
 */
export function layout(blocks, options = {}) {
	const s = { ...DEFAULT_SIZES, ...options };
	const groups = [];

	let y = s.padding;
	let width = 0;

	for (const [index, block] of blocks.entries()) {
		const isChar = block.kind === "char";
		// A character constant is a value, not an address: no pointer slot.
		const showPointer = block.name !== null && !isChar;

		const memoryWidth = block.bytes.length * s.cell;
		const pointerWidth = s.pointerBytes * s.pointerCell;
		// Centre the pointer slot on the first byte so the arrow stays vertical,
		// letting the slot overhang the row to the left when it is the wider one.
		const shift = showPointer ? Math.max(0, pointerWidth / 2 - s.cell / 2) : 0;
		// A lone character constant is a value: its name sits above the cell.
		// A merged span of indexed writes is a contiguous array: its name sits
		// below the row, with no pointer slot in between.
		const labelAbove = block.name !== null && isChar && !block.isArray;
		const labelBelow = block.name !== null && isChar && block.isArray;
		const top = y + (labelAbove ? s.nameGap : 0);
		const pointerTop = top + s.cellHeight + s.arrow;
		const rowBottom = top + s.cellHeight;
		const nameBaseline = showPointer
			? pointerTop + s.pointerCellHeight + s.nameGap
			: labelBelow
				? rowBottom + s.nameGap
				: rowBottom;

		groups.push({
			index,
			bytes: block.bytes,
			name: block.name,
			isArray: block.isArray,
			isChar,
			terminated: block.terminated,
			showPointer,
			labelAbove,
			labelBelow,
			x: shift,
			y: top,
			labelBaseline: y + s.nameGap,
			arrowTop: top + s.cellHeight,
			arrowBottom: pointerTop,
			pointerX: s.cell / 2 - pointerWidth / 2 + shift,
			pointerY: pointerTop,
			pointerWidth,
			nameBaseline,
		});

		const groupWidth = showPointer
			? Math.max(memoryWidth + shift, pointerWidth + shift)
			: memoryWidth + shift;
		width = Math.max(width, groupWidth);
		y = groups[groups.length - 1].nameBaseline + 4 + s.groupGap;
	}

	return {
		sizes: s,
		groups,
		width: width + s.padding * 2,
		height: Math.max(0, y - s.groupGap - 4) + s.padding,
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
 * @param {ReturnType<typeof import("./parse.js").parseCode>} blocks
 * @param {{baseAddress?: number, addressStride?: number, sizes?: object}} [options]
 * @returns {string} an `<svg>` element, or "" when there is nothing to draw
 */
export function renderSVG(blocks, options = {}) {
	if (blocks.length === 0) return "";

	const base = options.baseAddress ?? 0x1000;
	const stride = options.addressStride ?? 0x40;
	const plan = layout(blocks, options.sizes);
	const s = plan.sizes;

	const out = [
		`<svg xmlns="http://www.w3.org/2000/svg" width="${plan.width}" height="${plan.height}"` +
			` viewBox="0 0 ${plan.width} ${plan.height}" role="img" aria-label="${escapeXml(describe(blocks))}">`,
	];

	for (const group of plan.groups) {
		const address = base + group.index * stride;
		const bytes = group.bytes;
		const nulIndex = !group.isChar && group.terminated ? bytes.length - 1 : -1;

		out.push(`<g class="mp-group">`);

		// Lone character constant: the variable name sits above the cell.
		if (group.labelAbove) {
			out.push(label(group.x, group.labelBaseline, group.name, "mp-label"));
		}

		for (const [index, byte] of bytes.entries()) {
			const isNul = index === nulIndex;
			out.push(`<g class="mp-cell${isNul ? " mp-cell--nul" : ""}">`);
			out.push(rect(group.x + index * s.cell, group.y, s.cell, s.cellHeight, "mp-slot"));
			out.push(
				label(
					group.x + index * s.cell + s.cell / 2,
					group.y + s.cellHeight / 2,
					displayByte(byte),
					"mp-glyph",
					"middle",
				),
			);
			out.push("</g>");
		}

		// Contiguous indexed writes: the array name sits centred under the row.
		if (group.labelBelow) {
			const centre = group.x + (bytes.length * s.cell) / 2;
			out.push(label(centre, group.nameBaseline, `${group.name}[]`, "mp-name", "middle"));
		}

		if (group.showPointer) {
			const cx = group.pointerX + group.pointerWidth / 2;
			const h = s.arrowHead;
			out.push(
				`<g class="mp-arrow">` +
					`<path d="M ${cx} ${group.arrowTop} V ${group.arrowBottom} M ${cx - h} ${group.arrowTop + h} L ${cx} ${group.arrowTop} L ${cx + h} ${group.arrowTop + h}"></path>` +
					`</g>`,
			);

			out.push(`<g class="mp-pointer">`);
			for (const [index, byte] of toPointerBytes(address, s.pointerBytes).entries()) {
				const x = group.pointerX + index * s.pointerCell;
				out.push(`<g class="mp-pointer-cell">`);
				out.push(rect(x, group.pointerY, s.pointerCell, s.pointerCellHeight, "mp-slot"));
				out.push(
					label(x + s.pointerCell / 2, group.pointerY + s.pointerCellHeight / 2, byte.toString(16).padStart(2, "0"), "mp-glyph mp-glyph--hex", "middle"),
				);
				out.push("</g>");
			}
			out.push("</g>");

			out.push(label(cx, group.nameBaseline, group.isArray ? `${group.name}[]` : group.name, "mp-name", "middle"));
			out.push(`<title>${escapeXml(`${group.name} points at 0x${address.toString(16)}`)}</title>`);
		}

		out.push("</g>");
	}

	out.push("</svg>");
	return out.join("");
}
