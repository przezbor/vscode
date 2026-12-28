/**
 * Copyright (c) 2026 The xterm.js authors. All rights reserved.
 * @license MIT
 */

import { ImageRenderer } from '../ImageRenderer';
import {
  IKittyImageData,
  KittyCompression,
  KittyFormat,
  KittyPixelConstants
} from './KittyGraphicsTypes';

/**
 * Decode a stored kitty image payload into an ImageBitmap.
 *
 * Supports PNG (with optional zlib compression), raw RGB and raw RGBA (with optional zlib
 * compression). The decoded base bitmap is unmodified; cropping and scaling happen when a
 * placement is drawn.
 */
export async function createKittyBitmap(image: IKittyImageData, pixelLimit: number): Promise<ImageBitmap> {
  const isZlib = image.compression === KittyCompression.ZLIB;

  if (image.format === KittyFormat.PNG) {
    // Decode PNG payloads directly from the stored Blob whenever possible (no extra zlib layer
    // and the Blob was already tagged as image/png at transmit time).
    let blob: Blob;
    if (isZlib) {
      const compressed = new Uint8Array(await image.data.arrayBuffer());
      const decompressed = await _decompressZlib(compressed);
      blob = new Blob([decompressed as BlobPart], { type: 'image/png' });
    } else {
      blob = image.data.type === 'image/png' ? image.data : new Blob([image.data], { type: 'image/png' });
    }
    if (!window.createImageBitmap) {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      return new Promise<ImageBitmap>((resolve, reject) => {
        img.addEventListener('load', () => {
          URL.revokeObjectURL(url);
          const canvas = ImageRenderer.createCanvas(window.document, img.width, img.height);
          canvas.getContext('2d')?.drawImage(img, 0, 0);
          createImageBitmap(canvas).then(resolve).catch(reject);
        });
        img.addEventListener('error', () => {
          URL.revokeObjectURL(url);
          reject(new Error('Failed to load image'));
        });
        img.src = url;
      });
    }
    return createImageBitmap(blob);
  }

  // Raw pixel data
  const width = image.width;
  const height = image.height;

  if (!width || !height) {
    throw new Error('Width and height required for raw pixel data');
  }

  const pixelCount = width * height;
  if (pixelCount > pixelLimit) {
    throw new Error('image exceeds pixel limit');
  }

  let bytes: Uint8Array = new Uint8Array(await image.data.arrayBuffer());

  if (isZlib) {
    bytes = await _decompressZlib(bytes);
  }

  const bytesPerPixel = image.format === KittyFormat.RGBA ? KittyPixelConstants.BYTES_PER_PIXEL_RGBA : KittyPixelConstants.BYTES_PER_PIXEL_RGB;
  const expectedBytes = pixelCount * bytesPerPixel;

  if (bytes.length < expectedBytes) {
    throw new Error('Insufficient pixel data');
  }

  if (image.format === KittyFormat.RGBA) {
    // RGBA: use bytes directly — no copy needed
    return createImageBitmap(new ImageData(new Uint8ClampedArray(bytes.buffer as ArrayBuffer, bytes.byteOffset, pixelCount * KittyPixelConstants.BYTES_PER_PIXEL_RGBA), width, height));
  }

  // RGB→RGBA: interleave alpha using uint32 block processing (4 pixels per iteration).
  // 3 uint32 reads + 4 uint32 writes per 4 pixels vs 28 byte reads/writes — ~6x faster.
  // Assumes little-endian (all modern browsers/Node.js).
  const data = new Uint8ClampedArray(pixelCount * KittyPixelConstants.BYTES_PER_PIXEL_RGBA);
  const src32 = new Uint32Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 4));
  const dst32 = new Uint32Array(data.buffer);
  const alignedPixels = pixelCount & ~3;  // round down to multiple of 4

  let srcOffset = 0;
  let dstOffset = 0;
  for (let i = 0; i < alignedPixels; i += 4) {
    const b0 = src32[srcOffset++];
    const b1 = src32[srcOffset++];
    const b2 = src32[srcOffset++];
    // Little-endian: pixel bytes are [R,G,B] → uint32 ABGR layout
    dst32[dstOffset++] = 0xFF000000 | b0;
    dst32[dstOffset++] = 0xFF000000 | (b0 >>> 24) | (b1 << 8);
    dst32[dstOffset++] = 0xFF000000 | (b1 >>> 16) | (b2 << 16);
    dst32[dstOffset++] = 0xFF000000 | (b2 >>> 8);
  }

  // Handle remaining 1–3 pixels
  let srcByte = alignedPixels * KittyPixelConstants.BYTES_PER_PIXEL_RGB;
  let dstByte = alignedPixels * KittyPixelConstants.BYTES_PER_PIXEL_RGBA;
  for (let i = alignedPixels; i < pixelCount; i++) {
    data[dstByte]     = bytes[srcByte];
    data[dstByte + 1] = bytes[srcByte + 1];
    data[dstByte + 2] = bytes[srcByte + 2];
    data[dstByte + 3] = KittyPixelConstants.ALPHA_OPAQUE;
    srcByte += KittyPixelConstants.BYTES_PER_PIXEL_RGB;
    dstByte += KittyPixelConstants.BYTES_PER_PIXEL_RGBA;
  }

  return createImageBitmap(new ImageData(data, width, height));
}

async function _decompressZlib(compressed: Uint8Array): Promise<Uint8Array> {
  try {
    return await _decompress(compressed, 'deflate');
  } catch {
    return await _decompress(compressed, 'deflate-raw');
  }
}

async function _decompress(compressed: Uint8Array, format: 'deflate' | 'deflate-raw'): Promise<Uint8Array> {
  const ds = new DecompressionStream(format);
  const writer = ds.writable.getWriter();
  writer.write(compressed as BufferSource);
  writer.close();

  const chunks: Uint8Array[] = [];
  const reader = ds.readable.getReader();

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }

  const totalLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const result = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}
