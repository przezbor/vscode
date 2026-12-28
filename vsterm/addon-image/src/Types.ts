/**
 * Copyright (c) 2020 The xterm.js authors. All rights reserved.
 * @license MIT
 */

import type { IDisposable, IMarker, Terminal } from '@xterm/xterm';
import type { AttributeData as AttributeDataType } from 'common/buffer/AttributeData';

// Runtime re-export. This is only referenced in type positions by the protocol handlers, so the
// bundler elides the import, but it keeps the public type surface compatible with upstream.
export { AttributeData } from 'common/buffer/AttributeData';

/**
 * Minimal parser and terminal types used by this addon. They intentionally only describe the
 * private core members the addon accesses, mirroring upstream `Types.ts` without pulling in
 * browser/common source files that are not part of the addon package.
 */

export interface IParams {
  params: number[];
  length: number;
  subParams?: number[][];
  toArray(): (number | number[])[];
  hasSubParams?(idx: number): boolean;
  getSubParams?(idx: number): Int32Array | null;
}

export interface IDcsHandler {
  hook(params: IParams): void;
  put(data: Uint32Array, start: number, end: number): void;
  unhook(success: boolean): boolean | Promise<boolean>;
}

export interface IOscHandler {
  start(): void;
  put(data: Uint32Array, start: number, end: number): void;
  end(success: boolean): boolean | Promise<boolean>;
}

export interface IApcHandler {
  start(): void;
  put(data: Uint32Array, start: number, end: number): void;
  end(success: boolean): boolean | Promise<boolean>;
}

export interface IEscapeSequenceParser {
  registerDcsHandler(fallback: { final: string }, handler: IDcsHandler): IDisposable;
  registerApcHandler(fallback: { final: string }, handler: IApcHandler): IDisposable;
  registerOscHandler(ident: number, handler: (data: string) => boolean | Promise<boolean>): IDisposable;
}

export interface ICellSize {
  width: number;
  height: number;
}

export interface ICanvasSize {
  width: number;
  height: number;
}

export interface IRenderDimensions {
  css: {
    cell: ICellSize;
    canvas: ICanvasSize;
  };
}

export interface IRenderService {
  refreshRows(start: number, end: number): void;
  setRenderer(renderer: unknown): void;
}

export interface IColorSet {
  rgba: number;
}

export interface ReadonlyColorSet {
  foreground: IColorSet;
  background: IColorSet;
  ansi: IColorSet[];
}

export interface IThemeService {
  colors: ReadonlyColorSet | undefined;
}

export interface ICoreBrowserService {
  window: Window;
}

export interface IExtendedAttrsLike {
  payload?: unknown;
}

export interface IBufferLineExt {
  readonly length: number;
  getExtended(col: number): IExtendedAttrsLike | undefined;
  loadCell(col: number, cell: unknown): void;
  setCell(col: number, cell: unknown): void;
  hasContent(col: number): boolean;
}

export interface IBufferLinesExt {
  readonly length: number;
  get(index: number): IBufferLineExt | undefined;
}

export interface IBufferExt {
  readonly lines: IBufferLinesExt;
  x: number;
  y: number;
  ybase: number;
  ydisp: number;
}

export interface IInputHandlerExt {
  _parser: IEscapeSequenceParser;
  _curAttrData: AttributeDataType;
  _dirtyRowTracker: {
    markRangeDirty(y1: number, y2: number): void;
    markAllDirty(): void;
    markDirty(y: number): void;
  };
  onRequestReset(handler: () => void): IDisposable;
  lineFeed(): void;
}

export interface ICoreServiceExt {
  triggerDataEvent(data: string, wasUserInput?: boolean): void;
}

export interface ICoreTerminalExt {
  buffer: IBufferExt;
  cols: number;
  rows: number;
  coreService: ICoreServiceExt;
  _inputHandler: IInputHandlerExt;
  _renderService: IRenderService;
  _themeService: IThemeService | undefined;
  _coreBrowserService: ICoreBrowserService | undefined;
  optionsService: {
    onOptionChange(callback: (option: string) => void): IDisposable;
  };
  open(parent: HTMLElement): void;
  screenElement: HTMLElement | undefined;
}

export interface ITerminalExt extends Terminal {
  _core: ICoreTerminalExt;
}

/**
 * Plugin ctor options.
 */
export interface IImageAddonOptions {
  enableSizeReports: boolean;
  pixelLimit: number;
  storageLimit: number;
  showPlaceholder: boolean;
  sixelSupport: boolean;
  sixelScrolling: boolean;
  sixelPaletteLimit: number;
  sixelSizeLimit: number;
  iipSupport: boolean;
  iipSizeLimit: number;
  kittySupport: boolean;
  kittySizeLimit: number;
}

export interface IResetHandler {
  // attached to RIS and DECSTR
  reset(): void;
}

export type ImageLayer = 'top' | 'bottom';
export type CursorPos = 'vt340' | 'iip';
export type BufferType = 'normal' | 'alternate';

export interface IAddImageOpts {
  scrolling: boolean;
  layer: ImageLayer;
  zIndex: number;
  cursorPos: CursorPos;
}

export interface IImageSpec {
  orig: HTMLCanvasElement | ImageBitmap | undefined;
  origCellSize: ICellSize;
  actual: HTMLCanvasElement | ImageBitmap | undefined;
  actualCellSize: ICellSize;
  marker: IMarker | undefined;
  tileCount: number;
  bufferType: BufferType;
  layer: ImageLayer;
  zIndex: number;
}

/**
 * A kitty placement that is rendered independently of the terminal buffer cells.
 *
 * Unlike sixel images, kitty placements are not stored in cell attributes. They are anchored to a
 * buffer line marker and drawn on the image layer canvas, so writing text (including spaces) over
 * the covered cells cannot delete or corrupt them. The decoded base bitmap is owned by the kitty
 * image storage and shared by all placements of the same image.
 */
export interface IImagePlacement {
  /** Internal storage id, unique across all placements. */
  readonly id: number;
  /** Monotonic insertion order, used for deterministic stacking and LRU decisions. */
  readonly seq: number;
  /** Kitty image id. */
  readonly kittyId: number;
  /** Kitty placement id as sent by the client (0 for anonymous placements). */
  readonly kittyPlacementId: number;
  /** Placement key within the kitty image: positive placement id, or negative for anonymous. */
  readonly key: number;
  /** Buffer line anchor. Its `line` tracks scrolling, insertion and trimming. */
  readonly marker: IMarker | undefined;
  /** Buffer the placement was created in. */
  readonly bufferType: BufferType;
  /** Anchor cell column. */
  readonly col: number;
  /** Number of cells covered horizontally from the anchor. */
  readonly cols: number;
  /** Number of cells covered vertically from the anchor. */
  readonly rows: number;
  /** Pixel offset within the first cell. */
  readonly offsetX: number;
  /** Pixel offset within the first cell. */
  readonly offsetY: number;
  /** Source rectangle in the decoded base bitmap (pixels). */
  readonly sourceX: number;
  readonly sourceY: number;
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  /**
   * Whether c and/or r were specified and the source rectangle is stretched to the cell
   * rectangle. When false the source rectangle is displayed at its natural pixel size.
   */
  readonly scaled: boolean;
  readonly layer: ImageLayer;
  readonly zIndex: number;
  /** Decoded base bitmap shared by all placements of the image. */
  readonly bitmap: ImageBitmap;
}

export type IImagePlacementInit = Omit<IImagePlacement, 'id' | 'seq'>;
