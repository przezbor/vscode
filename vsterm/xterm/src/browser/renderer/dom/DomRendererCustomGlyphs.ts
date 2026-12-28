/**
 * Copyright (c) 2021 The xterm.js authors. All rights reserved.
 * @license MIT
 *
 * Vector glyph rendering for the DOM renderer. The font's box drawing / block glyphs are
 * rasterized with the font's hinted ink height, which does not always match the cell height
 * calculated by the renderer (for example when the window zoom or display scaling results in a
 * fractional device pixel ratio). This makes solid blocks and vertical box drawing lines leave
 * gaps between rows. Drawing the same vector shapes as the WebGL renderer's custom glyphs as
 * cell-filling SVG masks guarantees that these characters fill their cell at any zoom / DPI.
 */

import { customGlyphDefinitions, type CustomGlyphPart } from './DomRendererCustomGlyphDefinitions';

export const CUSTOM_GLYPH_CLASS = 'xterm-custom-glyph';
export const CUSTOM_GLYPH_CLASS_PREFIX = 'xterm-custom-glyph-';

export interface IDomRendererCustomGlyphOptions {
	dpr: number;
	fontSize: number;
	cellWidth: number;
	cellHeight: number;
}

function formatNumber(value: number): string {
	const rounded = Math.round(value * 10000) / 10000;
	return String(Object.is(rounded, -0) ? 0 : rounded);
}

function normalizePathNumbers(d: string): string {
	return d.replace(/-?(?:\d+\.\d+|\.\d+|\d+)(?:e[-+]?\d+)?/gi, match => formatNumber(parseFloat(match)));
}

interface IRectilinearSubpath {
	points: [number, number][];
	closed: boolean;
}

/**
 * Parses a path that only consists of horizontal/vertical lines (M/L/H/V/Z) into point lists.
 * Returns undefined for anything else (curves, diagonals, unsupported commands) so callers can
 * fall back to rendering the original stroked path. Rectilinear paths are rendered as filled
 * rectangles instead (see `_buildRectilinearRects`).
 */
function parseRectilinearSubpaths(d: string): IRectilinearSubpath[] | undefined {
	const subpaths: IRectilinearSubpath[] = [];
	let current: IRectilinearSubpath | undefined;
	let currentX = 0;
	let currentY = 0;
	for (const instruction of d.trim().split(/\s+/)) {
		if (!instruction) {
			continue;
		}
		const type = instruction[0];
		const args = instruction.substring(1).split(',').map(parseFloat);
		switch (type) {
			case 'M': {
				if (args.length !== 2 || !isFinite(args[0]) || !isFinite(args[1])) {
					return undefined;
				}
				currentX = args[0];
				currentY = args[1];
				current = { points: [[currentX, currentY]], closed: false };
				subpaths.push(current);
				break;
			}
			case 'L': {
				if (!current || args.length !== 2 || !isFinite(args[0]) || !isFinite(args[1])) {
					return undefined;
				}
				if (args[0] !== currentX && args[1] !== currentY) {
					return undefined;
				}
				if (args[0] !== currentX || args[1] !== currentY) {
					current.points.push([args[0], args[1]]);
					currentX = args[0];
					currentY = args[1];
				}
				break;
			}
			case 'H': {
				if (!current || args.length !== 1 || !isFinite(args[0])) {
					return undefined;
				}
				if (args[0] !== currentX) {
					current.points.push([args[0], currentY]);
					currentX = args[0];
				}
				break;
			}
			case 'V': {
				if (!current || args.length !== 1 || !isFinite(args[0])) {
					return undefined;
				}
				if (args[0] !== currentY) {
					current.points.push([currentX, args[0]]);
					currentY = args[0];
				}
				break;
			}
			case 'Z': {
				if (!current) {
					return undefined;
				}
				current.closed = true;
				currentX = current.points[0][0];
				currentY = current.points[0][1];
				current = undefined;
				break;
			}
			default:
				return undefined;
		}
	}
	return subpaths;
}

interface ITileRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

export class DomRendererCustomGlyphs {
	private readonly _masks = new Map<number, string>();
	// Chromium rasterizes a mask image into a tile that is a whole number of device pixels and
	// snaps crispEdges geometry to that tile's device pixel grid. A box with a fractional device
	// pixel size stretches the SVG raster tile (e.g. 9.62 -> 10 device pixels), which turns 1px
	// lines into 2px lines in some columns and makes stroke thickness alternate between columns.
	// Size the overlay box and mask tile to whole device pixels and author the SVG in tile device
	// pixel units so every edge lands exactly on the device pixel grid.
	private readonly _tileWidthDevice: number;
	private readonly _tileHeightDevice: number;
	private readonly _tileWidthCss: number;
	private readonly _tileHeightCss: number;

	constructor(options: IDomRendererCustomGlyphOptions) {
		const tileWidthDevice = Math.max(1, Math.ceil(options.cellWidth * options.dpr - 1e-6));
		// Chromium lays out row heights quantized to 1/64 device pixel. Mirror that quantization
		// before rounding the tile height up so a row height barely above an integer device pixel
		// count (e.g. 22.005) does not produce an unnecessary extra overlap pixel (23 instead of 22).
		const layoutCellHeightDevice = Math.floor(options.cellHeight * options.dpr * 64 + 1e-6) / 64;
		const tileHeightDevice = Math.max(1, Math.ceil(layoutCellHeightDevice - 1e-6));
		this._tileWidthDevice = tileWidthDevice;
		this._tileHeightDevice = tileHeightDevice;
		this._tileWidthCss = tileWidthDevice / options.dpr;
		this._tileHeightCss = tileHeightDevice / options.dpr;
		const aspect = options.cellHeight > 0 ? options.cellWidth / options.cellHeight : 0.5;
		for (const key of Object.keys(customGlyphDefinitions)) {
			const code = Number(key);
			const mask = this._buildMask(customGlyphDefinitions[code], options, aspect);
			if (mask) {
				this._masks.set(code, mask);
			}
		}
	}

	public getGlyphClass(text: string): string | undefined {
		if (text.length !== 1) {
			return undefined;
		}
		const code = text.charCodeAt(0);
		return this._masks.has(code) ? `${CUSTOM_GLYPH_CLASS_PREFIX}${code.toString(16)}` : undefined;
	}

	public getCss(terminalSelector: string): string {
		const rowSelector = `${terminalSelector} .xterm-rows`;
		let css =
			// Position the glyph overlays against the row instead of the inline span. Every cell is
			// its own inline-block span and Chromium quantizes inline layout to 1/64 px, which
			// makes spans of the same column land at different x positions from row to row (and
			// accumulate drift along runs of separate spans). Anchoring to the row at x * cellWidth
			// keeps every column aligned across rows and makes glyphs fill their exact cell.
			`${rowSelector} > div {` +
			` position: relative;` +
			`}` +
			`${rowSelector} span.${CUSTOM_GLYPH_CLASS} {` +
			` -webkit-text-fill-color: transparent;` +
			`}` +
			`${rowSelector} span.${CUSTOM_GLYPH_CLASS}::before {` +
			` content: "";` +
			` position: absolute;` +
			` top: 0;` +
			` left: var(--xterm-custom-glyph-x, 0px);` +
			` width: ${formatNumber(this._tileWidthCss)}px;` +
			` height: ${formatNumber(this._tileHeightCss)}px;` +
			` background-color: currentColor;` +
			` -webkit-mask-size: 100% 100%;` +
			` mask-size: 100% 100%;` +
			` -webkit-mask-repeat: no-repeat;` +
			` mask-repeat: no-repeat;` +
			// The mask tile exactly matches the overlay box, anchor it at 0 0 instead of letting
			// `center` offset the mask by a device pixel when the overlay position is fractional.
			` -webkit-mask-position: 0 0;` +
			` mask-position: 0 0;` +
			` mask-mode: alpha;` +
			` pointer-events: none;` +
			`}`;
		for (const [code, mask] of this._masks) {
			const className = `${CUSTOM_GLYPH_CLASS_PREFIX}${code.toString(16)}`;
			// The mask is provided via a class rule (instead of repeating the data URI in every
			// span's style attribute) so that the browser can share the parsed mask across cells.
			const maskUrl = `url("data:image/svg+xml,${encodeURIComponent(mask).replace(/'/g, '%27')}")`;
			css +=
				`${rowSelector} span.${CUSTOM_GLYPH_CLASS}.${className}::before {` +
				` -webkit-mask-image: ${maskUrl};` +
				` mask-image: ${maskUrl};` +
				`}`;
		}
		return css;
	}

	/**
	 * Converts an axis-aligned stroked path into filled rectangles in tile device pixel units.
	 * Thickness is a whole number of device pixels (matching the stroke width) and all edges are
	 * snapped to the tile's integer pixel grid. Segments are extended by half the line thickness
	 * at joins (miter join) and left untouched at free ends (butt cap), matching the SVG stroke
	 * geometry the glyph definitions were authored against. Segments touching the cell border
	 * are extended to the full tile size so adjacent rows/columns overlap seamlessly.
	 */
	private _buildRectilinearRects(subpaths: IRectilinearSubpath[], strokeWidth: number, options: IDomRendererCustomGlyphOptions): ITileRect[] {
		const cellWidthDevice = options.cellWidth * options.dpr;
		const cellHeightDevice = Math.floor(options.cellHeight * options.dpr * 64 + 1e-6) / 64;
		const tileWidth = this._tileWidthDevice;
		const tileHeight = this._tileHeightDevice;
		const devicePx = Math.max(1, Math.round(strokeWidth * options.dpr));
		const half = devicePx / 2;
		const mapX = (value: number): number => value <= 0 ? 0 : value >= 1 ? tileWidth : value * cellWidthDevice;
		const mapY = (value: number): number => value <= 0 ? 0 : value >= 1 ? tileHeight : value * cellHeightDevice;
		const rects: ITileRect[] = [];
		for (const subpath of subpaths) {
			const points = subpath.points;
			const count = points.length;
			if (count < 2) {
				continue;
			}
			const segmentCount = subpath.closed ? count : count - 1;
			for (let i = 0; i < segmentCount; i++) {
				const p0 = points[i];
				const p1 = points[(i + 1) % count];
				const startJoin = subpath.closed || i > 0;
				const endJoin = subpath.closed || i < count - 2;
				if (p0[1] === p1[1]) {
					// Horizontal segment.
					const a0 = mapX(p0[0]);
					const a1 = mapX(p1[0]);
					if (a0 === a1) {
						continue;
					}
					const dir = a1 > a0 ? 1 : -1;
					const a0Ext = a0 - (startJoin ? dir * half : 0);
					const a1Ext = a1 + (endJoin ? dir * half : 0);
					const x0 = Math.round(Math.min(a0Ext, a1Ext));
					const x1 = Math.round(Math.max(a0Ext, a1Ext));
					if (x1 <= x0) {
						continue;
					}
					rects.push({
						x: x0,
						y: Math.round(mapY(p0[1]) - half),
						width: x1 - x0,
						height: devicePx
					});
				} else if (p0[0] === p1[0]) {
					// Vertical segment.
					const a0 = mapY(p0[1]);
					const a1 = mapY(p1[1]);
					if (a0 === a1) {
						continue;
					}
					const dir = a1 > a0 ? 1 : -1;
					const a0Ext = a0 - (startJoin ? dir * half : 0);
					const a1Ext = a1 + (endJoin ? dir * half : 0);
					const y0 = Math.round(Math.min(a0Ext, a1Ext));
					const y1 = Math.round(Math.max(a0Ext, a1Ext));
					if (y1 <= y0) {
						continue;
					}
					rects.push({
						x: Math.round(mapX(p0[0]) - half),
						y: y0,
						width: devicePx,
						height: y1 - y0
					});
				}
			}
		}
		return rects;
	}

	private _buildMask(parts: CustomGlyphPart[], options: IDomRendererCustomGlyphOptions, aspect: number): string | undefined {
		const { dpr, fontSize, cellWidth } = options;
		const cellWidthDevice = options.cellWidth * options.dpr;
		const cellHeightDevice = Math.floor(options.cellHeight * options.dpr * 64 + 1e-6) / 64;
		const tileWidthDevice = this._tileWidthDevice;
		const tileHeightDevice = this._tileHeightDevice;
		let crisp = true;
		const children: string[] = [];
		for (const part of parts) {
			switch (part.kind) {
				case 'rects': {
					// Block elements are authored in eighths of the cell. They fill the whole tile
					// (not just the true cell size) so adjacent block cells overlap and never leave
					// gaps between columns/rows.
					let d = '';
					for (const [x, y, w, h] of part.rects) {
						const x0 = Math.round(x * tileWidthDevice / 8);
						const y0 = Math.round(y * tileHeightDevice / 8);
						const x1 = Math.round((x + w) * tileWidthDevice / 8);
						const y1 = Math.round((y + h) * tileHeightDevice / 8);
						if (x1 <= x0 || y1 <= y0) {
							continue;
						}
						d += `M${x0},${y0}h${x1 - x0}v${y1 - y0}h${-(x1 - x0)}Z`;
					}
					children.push(`<path d="${d}" fill="#000"/>`);
					break;
				}
				case 'path': {
					const d = normalizePathNumbers(typeof part.d === 'function' ? part.d(0.15, 0.15 * aspect) : part.d);
					const subpaths = parseRectilinearSubpaths(d);
					if (part.strokeWidth !== undefined) {
						if (subpaths) {
							// Filled rectangles with snapped device pixel edges keep box drawing lines
							// a constant whole number of device pixels thick and crisp at fractional DPR.
							for (const rect of this._buildRectilinearRects(subpaths, part.strokeWidth, options)) {
								children.push(`<rect x="${rect.x}" y="${rect.y}" width="${rect.width}" height="${rect.height}" fill="#000"/>`);
							}
						} else {
							// Curves / diagonals cannot be expressed as axis-aligned rects.
							crisp = false;
							const devicePx = Math.max(1, Math.round(part.strokeWidth * dpr));
							const strokeWidth = formatNumber(devicePx / dpr);
							const transform = `scale(${formatNumber(cellWidthDevice)} ${formatNumber(cellHeightDevice)})`;
							children.push(`<path d="${d}" fill="none" stroke="#000" stroke-width="${strokeWidth}" vector-effect="non-scaling-stroke" transform="${transform}"/>`);
						}
					} else {
						if (!subpaths) {
							crisp = false;
						}
						const transform = `scale(${formatNumber(cellWidthDevice)} ${formatNumber(cellHeightDevice)})`;
						children.push(`<path d="${d}" fill="#000" transform="${transform}"/>`);
					}
					break;
				}
				case 'vector': {
					// Powerline separator glyphs (antialiased shapes, not pixel snapped).
					crisp = false;
					// Matches the WebGL custom glyph rasterizer: the glyph is scaled horizontally
					// inside the cell's left/right padding (padding is in half line widths).
					const halfLine = fontSize / 24;
					const left = part.leftPadding * halfLine / cellWidth;
					const right = part.rightPadding * halfLine / cellWidth;
					const scaleX = 1 - left - right;
					const transform = `translate(${formatNumber(left * cellWidthDevice)} 0) scale(${formatNumber(scaleX * cellWidthDevice)} ${formatNumber(cellHeightDevice)})`;
					const d = normalizePathNumbers(part.d);
					if (part.stroke) {
						const strokeWidth = formatNumber(fontSize / 12);
						children.push(`<path d="${d}" fill="none" stroke="#000" stroke-width="${strokeWidth}" vector-effect="non-scaling-stroke" transform="${transform}"/>`);
					} else {
						children.push(`<path d="${d}" fill="#000" transform="${transform}"/>`);
					}
					break;
				}
			}
		}
		if (children.length === 0) {
			return undefined;
		}
		// Explicit intrinsic dimensions (in CSS pixels matching the whole-device-pixel overlay
		// box) are required: without them Chromium falls back to the default 300x150 intrinsic
		// size and rasterizes the mask relative to each element's fractional x position. The
		// viewBox is in tile device pixel units so one SVG unit maps to exactly one device pixel.
		return `<svg xmlns="http://www.w3.org/2000/svg" width="${formatNumber(this._tileWidthCss)}" height="${formatNumber(this._tileHeightCss)}" viewBox="0 0 ${tileWidthDevice} ${tileHeightDevice}" preserveAspectRatio="none"${crisp ? ' shape-rendering="crispEdges"' : ''}><defs><clipPath id="c"><rect width="${tileWidthDevice}" height="${tileHeightDevice}"/></clipPath></defs><g clip-path="url(#c)">${children.join('')}</g></svg>`;
	}
}
