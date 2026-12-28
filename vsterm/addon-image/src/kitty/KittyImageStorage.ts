/**
 * Copyright (c) 2026 The xterm.js authors. All rights reserved.
 * @license MIT
 */

import { IDisposable } from '@xterm/xterm';
import { ImageStorage } from '../ImageStorage';
import { IImageAddonOptions, IImagePlacement, IImagePlacementInit } from '../Types';
import { createKittyBitmap } from './KittyImageDecoder';
import { IKittyImageData } from './KittyGraphicsTypes';

interface IKittyStoredImage {
  data: IKittyImageData;
  generation: number;
  bitmap?: ImageBitmap;
  bitmapPromise?: Promise<ImageBitmap>;
  decodedBytes: number;
  /** Placements of this image keyed by kitty placement key (positive p, or negative anonymous). */
  placements: Map<number, IImagePlacement>;
}

export type IKittyPlacementInit = Omit<IImagePlacementInit, 'id' | 'seq' | 'key'>;

// Kitty-specific image storage controller.
//
// Wraps shared ImageStorage with kitty protocol semantics:
// - tracks transmitted image payloads by kitty image id
// - caches decoded base bitmaps shared by all placements of an image
// - tracks placements per image (placement id -> placement)
// - mirrors placement removals done by shared ImageStorage (markers, alt buffer, reset)
// - applies payload and decoded-bitmap memory budgets
export class KittyImageStorage implements IDisposable {
  private static readonly _maxStoredImages = 256;

  private _nextImageId = 1;
  private _nextGeneration = 1;
  private _nextAnonymousKey = -1;
  private readonly _entries: Map<number, IKittyStoredImage> = new Map();
  private _storedBytes = 0;
  private _decodedBytes = 0;

  private readonly _previousOnPlacementRemoved: ((placement: IImagePlacement) => void) | undefined;
  private readonly _wrappedOnPlacementRemoved: (placement: IImagePlacement) => void;
  private readonly _handleStoragePlacementRemoved = (placement: IImagePlacement): void => {
    const entry = this._entries.get(placement.kittyId);
    if (entry && entry.placements.get(placement.key) === placement) {
      entry.placements.delete(placement.key);
    }
    this._previousOnPlacementRemoved?.(placement);
  };

  constructor(
    private readonly _storage: ImageStorage,
    private readonly _opts: IImageAddonOptions
  ) {
    this._previousOnPlacementRemoved = this._storage.onPlacementRemoved;
    this._wrappedOnPlacementRemoved = (placement: IImagePlacement) => this._handleStoragePlacementRemoved(placement);
    this._storage.onPlacementRemoved = this._wrappedOnPlacementRemoved;
  }

  // Stored payloads are kept off-heap as Blobs, but they still consume memory. Bound them
  // relative to the configured image storage limit (default 128 MB -> 256 MB payload budget).
  private get _maxStoredBytes(): number {
    return Math.min(512, Math.max(64, this._opts.storageLimit * 2)) * 1024 * 1024;
  }

  // Decoded base bitmaps live on the JS heap as RGBA data. Bound them by the configured
  // storageLimit (default 128 MB). An image currently being placed is exempt while its
  // placement is about to be registered.
  private get _maxDecodedBytes(): number {
    return Math.max(0, Math.floor(this._opts.storageLimit * 1024 * 1024));
  }

  public reset(): void {
    this.deleteAll();
    this._nextImageId = 1;
    this._nextAnonymousKey = -1;
  }

  public dispose(): void {
    this.reset();
    if (this._storage.onPlacementRemoved === this._wrappedOnPlacementRemoved) {
      this._storage.onPlacementRemoved = this._previousOnPlacementRemoved;
    }
  }

  public hasImage(kittyId: number): boolean {
    return this._entries.has(kittyId);
  }

  public storeImage(id: number | undefined, imageData: Omit<IKittyImageData, 'id'>): number {
    const imageId = id ?? this._nextImageId++;

    // Re-transmitting the same image id replaces the stored data and removes all placements.
    const previous = this._entries.get(imageId);
    if (previous) {
      this._removeEntryPlacements(previous);
      this._freeEntry(imageId, previous);
    }

    const image: IKittyImageData = {
      ...imageData,
      id: imageId
    };
    const entry: IKittyStoredImage = {
      data: image,
      generation: ++this._nextGeneration,
      decodedBytes: 0,
      placements: new Map()
    };
    this._entries.set(imageId, entry);
    this._storedBytes += image.data.size;

    this._enforcePayloadBudget(imageId);
    return imageId;
  }

  /**
   * Returns stored image data and refreshes its LRU position.
   */
  public getImage(kittyId: number): IKittyImageData | undefined {
    const entry = this._entries.get(kittyId);
    if (!entry) {
      return undefined;
    }
    this._touch(kittyId, entry);
    return entry.data;
  }

  /**
   * Returns an already decoded bitmap for synchronous placement creation.
   */
  public getBitmap(kittyId: number): ImageBitmap | undefined {
    return this._entries.get(kittyId)?.bitmap;
  }

  /**
   * Ensures the image is decoded and returns its base bitmap. Resolves synchronously from the
   * cache when possible; the returned promise is shared by concurrent callers.
   */
  public decodeBitmap(kittyId: number): Promise<ImageBitmap> {
    const entry = this._entries.get(kittyId);
    if (!entry) {
      return Promise.reject(new Error('image not found'));
    }
    if (entry.bitmap) {
      return Promise.resolve(entry.bitmap);
    }
    if (entry.bitmapPromise) {
      return entry.bitmapPromise;
    }
    const generation = entry.generation;
    let promise: Promise<ImageBitmap>;
    promise = createKittyBitmap(entry.data, this._opts.pixelLimit).then(bitmap => {
      if (this._entries.get(kittyId) !== entry || entry.generation !== generation) {
        bitmap.close();
        throw new Error('image data was replaced while decoding');
      }
      if (entry.bitmapPromise === promise) {
        entry.bitmapPromise = undefined;
      }
      entry.bitmap = bitmap;
      entry.decodedBytes = bitmap.width * bitmap.height * 4;
      this._decodedBytes += entry.decodedBytes;
      this._enforceDecodedBudget(kittyId);
      return bitmap;
    }, error => {
      if (entry.bitmapPromise === promise) {
        entry.bitmapPromise = undefined;
      }
      throw error;
    });
    entry.bitmapPromise = promise;
    return promise;
  }

  /**
   * Register a placement for an image. Same positive placement id replaces the prior placement
   * of that image; placement id 0 creates a new anonymous placement.
   */
  public addPlacement(kittyId: number, init: IKittyPlacementInit): IImagePlacement | undefined {
    const entry = this._entries.get(kittyId);
    if (!entry || !entry.bitmap || entry.bitmap !== init.bitmap) {
      return undefined;
    }
    const key = init.kittyPlacementId > 0 ? init.kittyPlacementId : this._nextAnonymousKey--;
    const existing = entry.placements.get(key);
    if (existing) {
      this.removePlacement(existing);
    }
    const placement = this._storage.addPlacement({ ...init, key });
    if (!placement) {
      return undefined;
    }
    entry.placements.set(key, placement);
    this._touch(kittyId, entry);
    return placement;
  }

  public removePlacement(placement: IImagePlacement): boolean {
    let removed = false;
    const entry = this._entries.get(placement.kittyId);
    if (entry && entry.placements.get(placement.key) === placement) {
      entry.placements.delete(placement.key);
      removed = true;
    }
    if (this._storage.getPlacement(placement.id) === placement) {
      this._storage.removePlacement(placement.id);
      removed = true;
    }
    return removed;
  }

  public removeAllPlacements(kittyId: number): IImagePlacement[] {
    const entry = this._entries.get(kittyId);
    if (!entry) {
      return [];
    }
    return this._removeEntryPlacements(entry);
  }

  public getPlacements(kittyId?: number): IImagePlacement[] {
    if (kittyId !== undefined) {
      const entry = this._entries.get(kittyId);
      return entry ? [...entry.placements.values()] : [];
    }
    const placements: IImagePlacement[] = [];
    for (const entry of this._entries.values()) {
      for (const placement of entry.placements.values()) {
        placements.push(placement);
      }
    }
    return placements;
  }

  /**
   * Frees the stored image data if the image has no remaining placements. Used by the uppercase
   * delete selectors.
   */
  public freeImageDataIfUnplaced(kittyId: number): boolean {
    const entry = this._entries.get(kittyId);
    if (!entry || entry.placements.size > 0) {
      return false;
    }
    this._freeEntry(kittyId, entry);
    return true;
  }

  public deleteById(kittyId: number): void {
    const entry = this._entries.get(kittyId);
    if (!entry) {
      return;
    }
    this._removeEntryPlacements(entry);
    this._freeEntry(kittyId, entry);
  }

  public deleteAll(): void {
    for (const [kittyId, entry] of [...this._entries]) {
      this._removeEntryPlacements(entry);
      this._freeEntry(kittyId, entry);
    }
    this._entries.clear();
    this._storedBytes = 0;
    this._decodedBytes = 0;
  }

  public get images(): ReadonlyMap<number, IKittyImageData> {
    const images = new Map<number, IKittyImageData>();
    for (const [kittyId, entry] of this._entries) {
      images.set(kittyId, entry.data);
    }
    return images;
  }

  public get lastImageId(): number {
    return this._nextImageId - 1;
  }

  private _touch(kittyId: number, entry: IKittyStoredImage): void {
    if (this._entries.get(kittyId) !== entry) {
      return;
    }
    this._entries.delete(kittyId);
    this._entries.set(kittyId, entry);
  }

  private _removeEntryPlacements(entry: IKittyStoredImage): IImagePlacement[] {
    const removed: IImagePlacement[] = [];
    for (const placement of [...entry.placements.values()]) {
      entry.placements.delete(placement.key);
      removed.push(placement);
      if (this._storage.getPlacement(placement.id) === placement) {
        this._storage.removePlacement(placement.id);
      }
    }
    return removed;
  }

  private _closeBitmap(entry: IKittyStoredImage): void {
    if (entry.bitmap) {
      entry.bitmap.close();
      entry.bitmap = undefined;
    }
    if (entry.decodedBytes) {
      this._decodedBytes -= entry.decodedBytes;
      entry.decodedBytes = 0;
    }
  }

  private _freeEntry(kittyId: number, entry: IKittyStoredImage): void {
    this._entries.delete(kittyId);
    this._closeBitmap(entry);
    this._storedBytes -= entry.data.data.size;
  }

  private _enforcePayloadBudget(keepKittyId?: number): void {
    while (this._entries.size > KittyImageStorage._maxStoredImages || this._storedBytes > this._maxStoredBytes) {
      let victimId: number | undefined;
      for (const [kittyId, entry] of this._entries) {
        if (kittyId !== keepKittyId && entry.placements.size === 0) {
          victimId = kittyId;
          break;
        }
      }
      if (victimId === undefined) {
        break;
      }
      this._freeEntry(victimId, this._entries.get(victimId)!);
    }
  }

  private _enforceDecodedBudget(exemptKittyId?: number): void {
    while (this._decodedBytes > this._maxDecodedBytes) {
      let unplacedId: number | undefined;
      let placedId: number | undefined;
      for (const [kittyId, entry] of this._entries) {
        if (kittyId === exemptKittyId || !entry.bitmap) {
          continue;
        }
        if (entry.placements.size === 0) {
          unplacedId = kittyId;
          break;
        }
        if (placedId === undefined) {
          placedId = kittyId;
        }
      }
      if (unplacedId !== undefined) {
        this._closeBitmap(this._entries.get(unplacedId)!);
        continue;
      }
      if (placedId !== undefined) {
        const entry = this._entries.get(placedId)!;
        this._removeEntryPlacements(entry);
        this._closeBitmap(entry);
        continue;
      }
      break;
    }
  }
}
