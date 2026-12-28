/**
 * Copyright (c) 2026 The xterm.js authors. All rights reserved.
 * @license MIT
 */

import { IDisposable, IMarker } from '@xterm/xterm';
import { IApcHandler, IImageAddonOptions, IResetHandler, ITerminalExt, ImageLayer, BufferType, IImagePlacement } from '../Types';
import { ImageRenderer } from '../ImageRenderer';
import { CELL_SIZE_DEFAULT } from '../ImageStorage';
import { KittyImageStorage } from './KittyImageStorage';
import Base64Decoder, { type DecodeStatus } from 'xterm-wasm-parts/lib/base64/Base64Decoder.wasm';
import {
  KittyAction,
  KittyFormat,
  KittyCompression,
  IKittyCommand,
  IPendingTransmission,
  IKittyImageData,
  KittyPixelConstants,
  parseKittyCommand
} from './KittyGraphicsTypes';

const enum Constants {
  // Memory limit for base64 decoder (4MB, same as IIPHandler)
  DECODER_KEEP_DATA = 4194304,
  DECODER_INITIAL_DATA = 4194304, // 4MB
  // Local mirror of const enum (esbuild can't inline const enums from external packages)
  DECODER_OK = 0,
  // Maximum control data size
  MAX_CONTROL_DATA_SIZE = 512,
  // Semicolon codepoint
  SEMICOLON = 0x3B
}

const DECODER_OK = Constants.DECODER_OK as unknown as DecodeStatus.OK;

// Cursor position and buffer identity captured synchronously when a placement command is
// processed, before any asynchronous bitmap decoding can happen.
interface IPlacementAnchor {
  marker: IMarker | undefined;
  bufferType: BufferType;
  savedX: number;
  savedY: number;
}

interface IPlacementGeometry {
  cols: number;
  rows: number;
  offsetX: number;
  offsetY: number;
  sourceX: number;
  sourceY: number;
  sourceWidth: number;
  sourceHeight: number;
  scaled: boolean;
  layer: ImageLayer;
  zIndex: number;
}

// Kitty graphics protocol handler with streaming base64 decoding.
export class KittyGraphicsHandler implements IApcHandler, IResetHandler, IDisposable {
  private _aborted = false;
  private _decodeError = false;

  private _activeDecoder: Base64Decoder | null = null;
  private readonly _maxEncodedBytes: number;
  private readonly _initialEncodedBytes: number;

  // Streaming related states

  // True while receiving control data (before semicolon).
  private _inControlData = true;

  // Buffer for control data.
  private _controlData = new Uint32Array(Constants.MAX_CONTROL_DATA_SIZE);
  private _controlLength = 0;

  // Pre-calculated encoded size limit
  private _encodedSizeLimit = 0;
  private _totalEncodedSize = 0;

  // Parsed command. These are the control data before semicolon.
  private _parsedCommand: IKittyCommand | null = null;

  // Storage related states

  private _pendingTransmissions: Map<number, IPendingTransmission> = new Map();
  // Tracks the pending key of the most recently started chunked upload.
  // Per spec, subsequent chunks only need m= (and optionally q=), without i=.
  // When a chunk arrives with no i=, this key is used to find the pending upload.
  private _lastPendingKey: number | undefined;

  constructor(
    private readonly _opts: IImageAddonOptions,
    private readonly _renderer: ImageRenderer,
    private readonly _kittyStorage: KittyImageStorage,
    private readonly _coreTerminal: ITerminalExt
  ) {
    // Convert decoded size limit -> max encoded bytes.
    this._maxEncodedBytes = Math.ceil(this._opts.kittySizeLimit * 4 / 3);
    // ensure we preallocate more than configured limit while using 4mb initial size.
    this._initialEncodedBytes = Math.min(Constants.DECODER_INITIAL_DATA, this._maxEncodedBytes);
  }

  public reset(): void {
    this._cleanupAllPending();
    if (this._activeDecoder) {
      this._activeDecoder.release();
      this._activeDecoder = null;
    }
    this._kittyStorage.reset();
  }

  public dispose(): void {
    this.reset();
  }

  private _removePendingEntry(key: number): void {
    this._pendingTransmissions.delete(key);
    if (this._lastPendingKey === key) {
      this._lastPendingKey = undefined;
    }
  }

  private _cleanupAllPending(): void {
    for (const pending of this._pendingTransmissions.values()) {
      pending.decoder.release();
    }
    this._pendingTransmissions.clear();
    this._lastPendingKey = undefined;
  }

  public start(): void {
    this._aborted = false;
    this._decodeError = false;
    this._inControlData = true;
    this._controlLength = 0;
    this._parsedCommand = null;
    // Pre-calculate encoded limit once: base64 is 4 bytes encoded → 3 bytes decoded
    this._encodedSizeLimit = this._maxEncodedBytes;
    this._totalEncodedSize = 0;
    this._activeDecoder = null;
  }

  public put(data: Uint32Array, start: number, end: number): void {
    if (this._aborted) return;

    if (!this._inControlData) {
      this._streamPayload(data, start, end);
    } else {
      // Scan for semicolon
      let controlEnd = end;
      for (let i = start; i < end; i++) {
        if (data[i] === Constants.SEMICOLON) {
          this._inControlData = false;
          controlEnd = i;
          break;
        }
      }

      // Copy control data
      const copyLength = controlEnd - start;
      if (this._controlLength + copyLength > Constants.MAX_CONTROL_DATA_SIZE) {
        this._aborted = true;
        return;
      }
      this._controlData.set(data.subarray(start, controlEnd), this._controlLength);
      this._controlLength += copyLength;

      if (!this._inControlData) {
        // Found semicolon - parse control data early for validation
        this._parsedCommand = parseKittyCommand(this._parseControlDataString());

        // Early validation: i+I conflict
        if (this._parsedCommand.id !== undefined && this._parsedCommand.imageNumber !== undefined) {
          this._sendResponse(this._parsedCommand.id, 'EINVAL:cannot specify both i and I keys', this._parsedCommand.quiet ?? 0);
          this._aborted = true;
          return;
        }

        // Delete action doesn't need payload - skip streaming
        if (this._parsedCommand.action === KittyAction.DELETE) {
          return;
        }

        // Stream remaining as payload
        const payloadStart = controlEnd + 1;
        if (payloadStart < end) {
          this._streamPayload(data, payloadStart, end);
        }
      }
    }
  }

  // Stream payload bytes into the base64 decoder.
  private _streamPayload(data: Uint32Array, start: number, end: number): void {
    if (this._aborted) return;

    // Check size limit (compare encoded bytes against pre-calculated limit)
    // Include cumulative size from pending transmission for multi-chunk images.
    // Per spec, subsequent chunks may omit i=, so fall back to _lastPendingKey.
    const pendingKey = this._parsedCommand?.id ?? this._lastPendingKey ?? 0;
    const pending = this._pendingTransmissions.get(pendingKey);
    const previousEncodedSize = pending?.totalEncodedSize ?? 0;
    this._totalEncodedSize += end - start;
    const cumulativeEncodedSize = previousEncodedSize + this._totalEncodedSize;
    if (cumulativeEncodedSize > this._encodedSizeLimit) {
      const decoderToRelease = this._activeDecoder ?? pending?.decoder;
      if (decoderToRelease) {
        decoderToRelease.release();
      }
      this._activeDecoder = null;
      if (pending) {
        this._removePendingEntry(pendingKey);
      }
      this._aborted = true;
      return;
    }

    if (this._decodeError) return;

    if (pending?.decoder && !this._activeDecoder) {
      this._activeDecoder = pending.decoder;
    }
    if (!this._activeDecoder) {
      this._activeDecoder = new Base64Decoder(Constants.DECODER_KEEP_DATA, this._maxEncodedBytes, this._initialEncodedBytes);
      this._activeDecoder.init();
    }

    if (this._activeDecoder.put(data.subarray(start, end)) !== DECODER_OK) {
      this._activeDecoder.release();
      this._activeDecoder = null;
      this._decodeError = true;
      if (pending) {
        this._removePendingEntry(pendingKey);
      }
    }
  }

  public end(success: boolean): boolean | Promise<boolean> {
    if (this._aborted || !success) {
      if (this._activeDecoder) {
        this._activeDecoder.release();
        this._activeDecoder = null;
      }
      return true;
    }

    // No semicolon = no payload (delete, capability query)
    if (this._inControlData) {
      return this._handleNoPayloadCommand();
    }

    // Use command parsed early in put() - i+I already validated there
    const cmd = this._parsedCommand!;

    // Delete action was handled by skipping payload - just execute
    if (cmd.action === KittyAction.DELETE) {
      return this._handleDelete(cmd);
    }

    // Per spec, subsequent chunks may omit i=, so fall back to _lastPendingKey.
    const pendingKey = cmd.id ?? this._lastPendingKey ?? 0;
    const isMoreComing = cmd.more === 1;
    const pending = this._pendingTransmissions.get(pendingKey);

    if (isMoreComing) {
      if (this._activeDecoder) {
        if (pending) {
          pending.totalEncodedSize += this._totalEncodedSize;
          pending.decodeError = pending.decodeError || this._decodeError;
        } else {
          this._pendingTransmissions.set(pendingKey, {
            cmd: { ...cmd },
            decoder: this._activeDecoder,
            totalEncodedSize: this._totalEncodedSize,
            decodeError: this._decodeError
          });
        }
        this._lastPendingKey = pendingKey;
        this._activeDecoder = null;
      }
      return true;
    }

    // Final chunk received — clear the last pending key
    if (pending) {
      this._lastPendingKey = undefined;
    }

    let decodeError = this._decodeError;
    let finalCmd = cmd;
    let decoder = this._activeDecoder;

    if (pending) {
      finalCmd = pending.cmd;
      decoder = pending.decoder;
      decodeError = decodeError || pending.decodeError;
      this._pendingTransmissions.delete(pendingKey);
    }

    let imageBytes = new Uint8Array(0);
    if (decoder) {
      if (decoder.end() !== DECODER_OK) {
        decodeError = true;
      }
      imageBytes = decoder.data8;
    }
    this._activeDecoder = null;

    // Handle command first — handlers copy the bytes into a Blob synchronously,
    // only then is it safe to release the decoder's wasm memory that imageBytes points into.
    const result = this._handleCommandWithBytesAndCmd(finalCmd, imageBytes, decodeError);
    if (decoder) {
      decoder.release();
    }
    return result;
  }

  // Command handling

  private _parseControlDataString(): string {
    let str = '';
    for (let i = 0; i < this._controlLength; i++) {
      str += String.fromCodePoint(this._controlData[i]);
    }
    return str;
  }

  private _handleNoPayloadCommand(): boolean | Promise<boolean> {
    const cmd = parseKittyCommand(this._parseControlDataString());

    // Per spec: specifying both i and I is an error
    if (cmd.id !== undefined && cmd.imageNumber !== undefined) {
      this._sendResponse(cmd.id, 'EINVAL:cannot specify both i and I keys', cmd.quiet ?? 0);
      return true;
    }

    const action = cmd.action ?? 't';

    switch (action) {
      case KittyAction.DELETE:
        return this._handleDelete(cmd);
      case KittyAction.QUERY:
        this._sendResponse(cmd.id ?? 0, 'OK', cmd.quiet ?? 0);
        return true;
      case KittyAction.PLACEMENT:
        return this._handlePlacement(cmd);
      default:
        // TODO: Implement remaining actions when needed:
        // - a=f (frame): animation frame operations
        // - a=a (animation): animation control
        // - a=c (compose): compose images
        if (cmd.id !== undefined) {
          this._sendResponse(cmd.id, 'EINVAL:unsupported action', cmd.quiet ?? 0);
        }
        return true;
    }
  }

  private _handleCommandWithBytesAndCmd(cmd: IKittyCommand, bytes: Uint8Array, decodeError: boolean): boolean | Promise<boolean> {
    const action = cmd.action ?? 't';
    const quiet = cmd.quiet ?? 0;

    switch (action) {
      case KittyAction.TRANSMIT: {
        const transmission = cmd.transmission ?? 'd';
        if (transmission !== 'd') {
          if (cmd.id !== undefined) {
            this._sendResponse(cmd.id, 'EINVAL:unsupported transmission medium', quiet);
          }
          return true;
        }
        if (decodeError) {
          if (cmd.id !== undefined) {
            this._sendResponse(cmd.id, 'EINVAL:invalid base64 data', quiet);
          }
          return true;
        }
        if (bytes.length > 0) {
          this._storeTransmittedImage(cmd, bytes);
          if (cmd.id !== undefined) {
            this._sendResponse(cmd.id, 'OK', quiet);
          }
        }
        return true;
      }
      case KittyAction.TRANSMIT_DISPLAY:
        return this._handleTransmitDisplay(cmd, bytes, decodeError);
      case KittyAction.QUERY:
        return this._handleQuery(cmd, bytes, decodeError);
      case KittyAction.PLACEMENT:
        // a=p ignores any payload — image data was already transmitted
        return this._handlePlacement(cmd);
      default:
        // TODO: Implement remaining actions when needed:
        // - a=f (frame): animation frame operations
        // - a=a (animation): animation control
        // - a=c (compose): compose images
        if (cmd.id !== undefined) {
          this._sendResponse(cmd.id, 'EINVAL:unsupported action', quiet);
        }
        return true;
    }
  }

  private _handlePlacement(cmd: IKittyCommand): boolean | Promise<boolean> {
    if (cmd.id === undefined) {
      this._sendResponse(0, 'EINVAL:image id required', cmd.quiet ?? 0, cmd.placementId);
      return true;
    }
    if (!this._kittyStorage.getImage(cmd.id)) {
      this._sendResponse(cmd.id, 'ENOENT:image not found', cmd.quiet ?? 0, cmd.placementId);
      return true;
    }
    return this._placeAndRespond(cmd, cmd.id, cmd.id, false);
  }

  private _storeTransmittedImage(cmd: IKittyCommand, bytes: Uint8Array): number {
    const format = (cmd.format ?? KittyFormat.RGBA) as 24 | 32 | 100;
    const compression = cmd.compression ?? '';
    return this._kittyStorage.storeImage(cmd.id, {
      // Tag uncompressed PNG payloads so they can be decoded straight from the Blob without
      // copying the data through an ArrayBuffer and a second Blob.
      data: new Blob([bytes as BlobPart], format === KittyFormat.PNG && compression !== KittyCompression.ZLIB ? { type: 'image/png' } : undefined),
      width: cmd.width ?? 0,
      height: cmd.height ?? 0,
      format,
      compression
    });
  }

  private _handleTransmitDisplay(cmd: IKittyCommand, bytes: Uint8Array, decodeError: boolean): boolean | Promise<boolean> {
    const quiet = cmd.quiet ?? 0;
    if (decodeError) {
      this._sendResponse(cmd.id ?? 0, 'EINVAL:invalid base64 data', quiet);
      return true;
    }
    const transmission = cmd.transmission ?? 'd';
    if (transmission !== 'd') {
      this._sendResponse(cmd.id ?? 0, 'EINVAL:unsupported transmission medium', quiet);
      return true;
    }

    let storedId: number | undefined;
    if (bytes.length > 0) {
      storedId = this._storeTransmittedImage(cmd, bytes);
    }
    const targetId = cmd.id ?? storedId ?? this._kittyStorage.lastImageId;
    if (targetId === undefined || !this._kittyStorage.getImage(targetId)) {
      this._sendResponse(cmd.id ?? storedId ?? 0, 'ENOENT:image not found', quiet, cmd.placementId);
      return true;
    }
    // When no image id was supplied, the terminal assigns one and must return it in the reply.
    return this._placeAndRespond(cmd, targetId, targetId, cmd.id === undefined);
  }

  private _handleQuery(cmd: IKittyCommand, bytes: Uint8Array, decodeError: boolean): boolean {
    const id = cmd.id ?? 0;
    const quiet = cmd.quiet ?? 0;

    // Per spec: reject unsupported transmission mediums (only t=d is supported atm)
    // TODO: When filesystem support is added (Node.js/Electron), update this to accept
    // t=f (file), t=t (temp file), and t=s (shared memory) and respond OK for queries.
    const transmission = cmd.transmission ?? 'd';
    if (transmission !== 'd') {
      this._sendResponse(id, 'EINVAL:unsupported transmission medium', quiet);
      return true;
    }

    // Check decode error first (invalid base64)
    if (decodeError) {
      this._sendResponse(id, 'EINVAL:invalid base64 data', quiet);
      return true;
    }

    // Capability query (no payload) - just respond OK
    if (bytes.length === 0) {
      this._sendResponse(id, 'OK', quiet);
      return true;
    }

    const format = cmd.format ?? KittyFormat.RGBA;

    if (format === KittyFormat.PNG) {
      this._sendResponse(id, 'OK', quiet);
    } else {
      const width = cmd.width ?? 0;
      const height = cmd.height ?? 0;

      if (!width || !height) {
        this._sendResponse(id, 'EINVAL:width and height required for raw pixel data', quiet);
        return true;
      }

      const bytesPerPixel = format === KittyFormat.RGBA ? KittyPixelConstants.BYTES_PER_PIXEL_RGBA : KittyPixelConstants.BYTES_PER_PIXEL_RGB;
      const expectedBytes = width * height * bytesPerPixel;

      if (bytes.length < expectedBytes) {
        this._sendResponse(id, `EINVAL:insufficient pixel data`, quiet);
        return true;
      }

      this._sendResponse(id, 'OK', quiet);
    }
    return true;
  }

  private _handleDelete(cmd: IKittyCommand): boolean {
    // Per spec: any delete command aborts incomplete chunked uploads.
    this._cleanupAllPending();

    const selector = cmd.deleteSelector ?? 'a';
    const isUpper = selector.length === 1 && selector >= 'A' && selector <= 'Z';
    const kind = selector.toLowerCase();

    const buffer = this._coreTerminal._core.buffer;
    const cols = this._coreTerminal.cols;
    const rows = this._coreTerminal.rows;
    const ydisp = buffer.ydisp;
    const activeBufferType = this._coreTerminal.buffer.active.type;

    const isActiveAtLine = (p: IImagePlacement, absLine: number): boolean => {
      if (p.bufferType !== activeBufferType) {
        return false;
      }
      const line = p.marker?.line ?? -1;
      return line >= 0 && absLine >= line && absLine < line + p.rows;
    };
    const intersectsViewportRows = (p: IImagePlacement): boolean => {
      const line = p.marker?.line ?? -1;
      if (line < 0) {
        return false;
      }
      const viewportRow = line - ydisp;
      return viewportRow < rows && viewportRow + p.rows > 0;
    };
    const intersectsViewportCols = (p: IImagePlacement): boolean => {
      return p.col < cols && p.col + p.cols > 0;
    };
    const isVisible = (p: IImagePlacement): boolean => {
      return p.bufferType === activeBufferType && intersectsViewportRows(p) && intersectsViewportCols(p);
    };
    const intersectsCell = (p: IImagePlacement, col: number, absLine: number): boolean => {
      return isActiveAtLine(p, absLine) && col >= p.col && col < p.col + p.cols;
    };
    const intersectsColumn = (p: IImagePlacement, col: number): boolean => {
      return p.bufferType === activeBufferType
        && intersectsViewportRows(p)
        && col >= p.col && col < p.col + p.cols;
    };
    const intersectsRow = (p: IImagePlacement, absLine: number): boolean => {
      return isActiveAtLine(p, absLine) && intersectsViewportCols(p);
    };

    const affected = new Set<number>();
    const removeMatching = (predicate: (placement: IImagePlacement) => boolean): void => {
      for (const placement of this._kittyStorage.getPlacements()) {
        if (predicate(placement) && this._kittyStorage.removePlacement(placement)) {
          affected.add(placement.kittyId);
        }
      }
    };

    switch (kind) {
      case 'a':
        removeMatching(isVisible);
        break;
      case 'i': {
        if (cmd.id !== undefined) {
          const kittyId = cmd.id;
          affected.add(kittyId);
          const placementId = cmd.placementId;
          if (placementId !== undefined && placementId > 0) {
            removeMatching(p => p.kittyId === kittyId && p.kittyPlacementId === placementId);
          } else {
            removeMatching(p => p.kittyId === kittyId);
          }
        }
        break;
      }
      case 'c': {
        // Cell under the cursor (buffer coordinates, including scrollback offset).
        const cursorCol = buffer.x;
        const cursorLine = buffer.ybase + buffer.y;
        removeMatching(p => intersectsCell(p, cursorCol, cursorLine));
        break;
      }
      case 'p': {
        const col = (cmd.x ?? 1) - 1;
        const row = (cmd.y ?? 1) - 1;
        if (col >= 0 && col < cols && row >= 0 && row < rows) {
          removeMatching(p => intersectsCell(p, col, ydisp + row));
        }
        break;
      }
      case 'q': {
        const col = (cmd.x ?? 1) - 1;
        const row = (cmd.y ?? 1) - 1;
        const zIndex = cmd.zIndex ?? 0;
        if (col >= 0 && col < cols && row >= 0 && row < rows) {
          removeMatching(p => p.zIndex === zIndex && intersectsCell(p, col, ydisp + row));
        }
        break;
      }
      case 'r': {
        const lo = cmd.x ?? 0;
        const hi = cmd.y ?? 0;
        for (const kittyId of this._kittyStorage.images.keys()) {
          if (kittyId >= lo && kittyId <= hi) {
            affected.add(kittyId);
          }
        }
        removeMatching(p => p.kittyId >= lo && p.kittyId <= hi);
        break;
      }
      case 'x': {
        const col = (cmd.x ?? 1) - 1;
        if (col >= 0 && col < cols) {
          removeMatching(p => intersectsColumn(p, col));
        }
        break;
      }
      case 'y': {
        const row = (cmd.y ?? 1) - 1;
        if (row >= 0 && row < rows) {
          removeMatching(p => intersectsRow(p, ydisp + row));
        }
        break;
      }
      case 'z': {
        const zIndex = cmd.zIndex ?? 0;
        removeMatching(p => p.zIndex === zIndex);
        break;
      }
      default:
        // Unsupported selectors (n/N, f/F) and unknown selectors are ignored.
        break;
    }

    if (isUpper) {
      for (const kittyId of affected) {
        this._kittyStorage.freeImageDataIfUnplaced(kittyId);
      }
    }
    return true;
  }

  private _sendResponse(id: number, message: string, quiet: number, placementId?: number, forceOk = false): void {
    const isOk = message === 'OK';
    if (quiet >= 2) return;
    if (isOk && quiet >= 1 && !forceOk) return;

    const pPart = placementId ? `,p=${placementId}` : '';
    const response = `\x1b_Gi=${id}${pPart};${message}\x1b\\`;
    this._coreTerminal._core.coreService.triggerDataEvent(response);
  }

  // Image placement

  private _captureAnchor(): IPlacementAnchor {
    const buffer = this._coreTerminal._core.buffer;
    return {
      marker: this._coreTerminal.registerMarker(0),
      bufferType: this._coreTerminal.buffer.active.type,
      savedX: buffer.x,
      savedY: buffer.y
    };
  }

  private _placeAndRespond(cmd: IKittyCommand, kittyId: number, responseId: number, forceOk: boolean): boolean | Promise<boolean> {
    const quiet = cmd.quiet ?? 0;
    const anchor = this._captureAnchor();
    const cached = this._kittyStorage.getBitmap(kittyId);
    if (cached) {
      this._finishPlacement(cmd, kittyId, cached, anchor, responseId, quiet, forceOk);
      return true;
    }
    let promise: Promise<ImageBitmap>;
    try {
      promise = this._kittyStorage.decodeBitmap(kittyId);
    } catch {
      this._sendErrorAndDisposeAnchor(anchor, responseId, quiet, cmd.placementId, forceOk);
      return true;
    }
    return promise.then(bitmap => {
      this._finishPlacement(cmd, kittyId, bitmap, anchor, responseId, quiet, forceOk);
      return true;
    }, () => {
      this._sendErrorAndDisposeAnchor(anchor, responseId, quiet, cmd.placementId, forceOk);
      return true;
    });
  }

  private _sendErrorAndDisposeAnchor(anchor: IPlacementAnchor, responseId: number, quiet: number, placementId: number | undefined, forceOk: boolean): void {
    const marker = anchor.marker;
    if (marker && marker.line >= 0) {
      marker.dispose();
    }
    this._sendResponse(responseId, 'EINVAL:image rendering failed', quiet, placementId, forceOk);
  }

  private _finishPlacement(
    cmd: IKittyCommand,
    kittyId: number,
    bitmap: ImageBitmap,
    anchor: IPlacementAnchor,
    responseId: number,
    quiet: number,
    forceOk: boolean
  ): boolean {
    const marker = anchor.marker;
    const geometry = this._computePlacementGeometry(cmd, bitmap);
    if (!geometry || !marker || marker.line < 0) {
      this._sendErrorAndDisposeAnchor(anchor, responseId, quiet, cmd.placementId, forceOk);
      return false;
    }

    const placement = this._kittyStorage.addPlacement(kittyId, {
      kittyId,
      kittyPlacementId: cmd.placementId ?? 0,
      marker,
      bufferType: anchor.bufferType,
      col: anchor.savedX,
      cols: geometry.cols,
      rows: geometry.rows,
      offsetX: geometry.offsetX,
      offsetY: geometry.offsetY,
      sourceX: geometry.sourceX,
      sourceY: geometry.sourceY,
      sourceWidth: geometry.sourceWidth,
      sourceHeight: geometry.sourceHeight,
      scaled: geometry.scaled,
      layer: geometry.layer,
      zIndex: geometry.zIndex,
      bitmap
    });
    if (!placement) {
      if (marker.line >= 0) {
        marker.dispose();
      }
      this._sendResponse(responseId, 'EINVAL:image rendering failed', quiet, cmd.placementId, forceOk);
      return false;
    }

    // Kitty cursor movement: C=1 leaves the cursor untouched, otherwise move it right by the
    // placement columns and down by the placement rows without scrolling.
    if (cmd.cursorMovement !== 1) {
      if (this._coreTerminal.buffer.active.type === anchor.bufferType) {
        const buffer = this._coreTerminal._core.buffer;
        buffer.x = Math.min(anchor.savedX + placement.cols, Math.max(0, this._coreTerminal.cols - 1));
        buffer.y = Math.min(anchor.savedY + placement.rows, Math.max(0, this._coreTerminal.rows - 1));
      }
    }

    this._sendResponse(responseId, 'OK', quiet, cmd.placementId, forceOk);
    return true;
  }

  private _computePlacementGeometry(cmd: IKittyCommand, bitmap: ImageBitmap): IPlacementGeometry | undefined {
    const cellSize = this._renderer.cellSize;
    const cw = cellSize.width > 0 ? cellSize.width : CELL_SIZE_DEFAULT.width;
    const ch = cellSize.height > 0 ? cellSize.height : CELL_SIZE_DEFAULT.height;

    const bitmapWidth = bitmap.width;
    const bitmapHeight = bitmap.height;
    const sourceX = Math.max(0, cmd.x ?? 0);
    const sourceY = Math.max(0, cmd.y ?? 0);
    const requestedWidth = cmd.sourceWidth || (bitmapWidth - sourceX);
    const requestedHeight = cmd.sourceHeight || (bitmapHeight - sourceY);
    const sourceWidth = Math.max(0, Math.min(requestedWidth, bitmapWidth - sourceX));
    const sourceHeight = Math.max(0, Math.min(requestedHeight, bitmapHeight - sourceY));
    if (sourceWidth === 0 || sourceHeight === 0) {
      return undefined;
    }

    const reqCols = cmd.columns !== undefined && cmd.columns > 0 ? cmd.columns : undefined;
    const reqRows = cmd.rows !== undefined && cmd.rows > 0 ? cmd.rows : undefined;
    let cols: number;
    let rows: number;
    if (reqCols !== undefined && reqRows !== undefined) {
      cols = reqCols;
      rows = reqRows;
    } else if (reqCols !== undefined) {
      cols = reqCols;
      rows = Math.max(1, Math.ceil((sourceHeight / sourceWidth) * (cols * cw) / ch));
    } else if (reqRows !== undefined) {
      rows = reqRows;
      cols = Math.max(1, Math.ceil((sourceWidth / sourceHeight) * (rows * ch) / cw));
    } else {
      cols = Math.ceil(sourceWidth / cw);
      rows = Math.ceil(sourceHeight / ch);
    }
    const scaled = reqCols !== undefined || reqRows !== undefined;

    // Per spec: X/Y are pixel offsets within the first cell, so clamp to cell dimensions.
    const offsetX = Math.min(Math.max(0, Math.floor(cmd.xOffset ?? 0)), Math.max(0, Math.floor(cw) - 1));
    const offsetY = Math.min(Math.max(0, Math.floor(cmd.yOffset ?? 0)), Math.max(0, Math.floor(ch) - 1));

    const contentWidth = scaled ? Math.ceil(cols * cw) : sourceWidth;
    const contentHeight = scaled ? Math.ceil(rows * ch) : sourceHeight;
    // Scaled placements with an offset are clipped to the placement rectangle; unscaled ones
    // use a transparent padded area around the natural-size image.
    const canvasWidth = scaled ? contentWidth : sourceWidth + offsetX;
    const canvasHeight = scaled ? contentHeight : sourceHeight + offsetY;
    if (!Number.isFinite(cols) || !Number.isFinite(rows) || cols < 1 || rows < 1) {
      return undefined;
    }
    if (contentWidth * contentHeight > this._opts.pixelLimit || canvasWidth * canvasHeight > this._opts.pixelLimit) {
      return undefined;
    }

    const zIndex = cmd.zIndex ?? 0;
    const layer: ImageLayer = zIndex < 0 ? 'bottom' : 'top';
    return {
      cols,
      rows,
      offsetX,
      offsetY,
      sourceX,
      sourceY,
      sourceWidth,
      sourceHeight,
      scaled,
      layer,
      zIndex
    };
  }

  public get images(): ReadonlyMap<number, IKittyImageData> {
    return this._kittyStorage.images;
  }

  public get pendingTransmissions(): ReadonlyMap<number, IPendingTransmission> {
    return this._pendingTransmissions;
  }
}
