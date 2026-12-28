/**
 * <memory-picture data-code='char* s = "Bonjour";'></memory-picture>
 *
 * Renders the typed memory blocks a C snippet allocates, with pointers drawn
 * as 8-byte blocks whose arrows point at their storage. Dependency-free custom
 * element; attach a shadow root so page CSS cannot reach the diagram.
 */

import { parseCode } from "./parse.js";
import { renderSVG } from "./render.js";

const STYLE = `
	:host {
		display: block;
		--mp-memory-fill: #f1f3f5;
		--mp-memory-stroke: #adb5bd;
		--mp-nul-fill: #fff3bf;
		--mp-nul-stroke: #f08c00;
		--mp-pointer-fill: #d0ebff;
		--mp-pointer-stroke: #4dabf7;
		--mp-text: #212529;
		--mp-ink: #495057;
		--mp-muted: #adb5bd;
		color: var(--mp-text);
	}

	:host([hidden]) {
		display: none;
	}

	svg {
		display: block;
		max-width: 100%;
		height: auto;
		overflow: visible;
	}

	.mp-slot {
		fill: var(--mp-memory-fill);
		stroke: var(--mp-memory-stroke);
		stroke-width: 1;
		shape-rendering: crispEdges;
	}

	.mp-cell--nul .mp-slot {
		fill: var(--mp-nul-fill);
		stroke: var(--mp-nul-stroke);
	}

	.mp-cell--pointer .mp-slot {
		fill: var(--mp-pointer-fill);
		stroke: var(--mp-pointer-stroke);
	}

	.mp-glyph {
		font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
		font-size: 14px;
	}

	.mp-glyph--hex,
	.mp-label {
		font-size: 12px;
	}

	.mp-address,
	.mp-field {
		font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
		fill: var(--mp-muted);
	}

	.mp-field {
		font-size: 11px;
	}

	.mp-name {
		font-family: inherit;
		font-size: 14px;
		font-weight: 600;
		fill: var(--mp-text);
	}

	.mp-label {
		fill: var(--mp-ink);
	}

	.mp-arrow {
		fill: none;
		stroke: var(--mp-ink);
		stroke-width: 1.5;
		stroke-linecap: round;
		stroke-linejoin: round;
	}

	@media (prefers-color-scheme: dark) {
		:host {
			--mp-memory-fill: #2b2f33;
			--mp-memory-stroke: #495057;
			--mp-nul-fill: #4a3a10;
			--mp-nul-stroke: #f08c00;
			--mp-pointer-fill: #123a5c;
			--mp-pointer-stroke: #339af0;
			--mp-text: #f1f3f5;
			--mp-ink: #adb5bd;
			--mp-muted: #6c757d;
		}
	}
`;

/** Parses an `0x`-prefixed address, returning undefined when absent or invalid. */
function readAddress(value) {
	if (value === null) return undefined;
	const parsed = Number.parseInt(value.trim(), 16);
	return Number.isNaN(parsed) ? undefined : parsed;
}

export class MemoryPicture extends HTMLElement {
	static observedAttributes = ["data-code", "address-base", "address-stride"];

	#surface;

	constructor() {
		super();
		const root = this.attachShadow({ mode: "open" });
		const style = document.createElement("style");
		style.textContent = STYLE;
		const surface = document.createElement("div");
		surface.part = "surface";
		root.append(style, surface);
		this.#surface = surface;
	}

	connectedCallback() {
		this.#render();
	}

	attributeChangedCallback() {
		if (this.isConnected) this.#render();
	}

	/**
	 * The C snippet to diagram, a view onto `data-code` so that the property
	 * and the attribute never disagree about which snippet is current.
	 */
	get code() {
		return this.getAttribute("data-code") ?? "";
	}

	set code(value) {
		this.setAttribute("data-code", String(value ?? ""));
	}

	#render() {
		this.#surface.innerHTML = renderSVG(parseCode(this.code), {
			baseAddress: readAddress(this.getAttribute("address-base")),
			addressStride: readAddress(this.getAttribute("address-stride")),
		});
	}
}

if (globalThis.customElements !== undefined && !customElements.get("memory-picture")) {
	customElements.define("memory-picture", MemoryPicture);
}
