import assert from 'node:assert';
import { Buffer } from 'node:buffer';
import type { Size } from '../types';
import { ifInNode } from '../utils';
import getPhoton from './get-photon';
import getSharp from './get-sharp';

export interface ImageInfo extends Size {}

const validBase64BodyPattern = /^[\w+/]+={0,2}$/;
const validBase64SlicePattern = /^[\w+/]+$/;
const dataUrlImagePrefixPattern = /^data:image\/[a-zA-Z0-9.+-]+;base64,/i;

function isValidBase64Body(value: string): boolean {
  // `\w` lets V8 use its fast ASCII bitmap loop; excluding `_` matches `[A-Za-z0-9+/]`.
  return (
    value.length % 4 !== 1 &&
    validBase64BodyPattern.test(value) &&
    !value.includes('_')
  );
}

function isValidBase64Slice(value: string): boolean {
  return validBase64SlicePattern.test(value) && !value.includes('_');
}
const pngIendChunk = Buffer.from([
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);
// Progressive JPEG header slice sizes:
// - 4,096 base64 chars (~3KB) reaches SOF in standard screenshots immediately.
// - 65,536 base64 chars (~48KB) covers screenshots with EXIF/ICC metadata.
const jpegHeaderSmallBase64SliceLen = 4096;
const jpegHeaderLargeBase64SliceLen = 65536;
const pngHeaderBase64SliceLen = 32;
const pngTailBase64SliceLen = 24;

export function hasPngSignature(buffer: Buffer): boolean {
  return (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  );
}

export function hasJpegSignature(buffer: Buffer): boolean {
  return (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  );
}

function stripImageDataUrlPrefix(imageBase64: string): string {
  if (imageBase64.startsWith('data:')) {
    const commaIdx = imageBase64.indexOf(',');
    if (commaIdx !== -1 && commaIdx < 64) {
      const prefix = imageBase64.slice(0, commaIdx + 1);
      if (dataUrlImagePrefixPattern.test(prefix)) {
        return imageBase64.slice(commaIdx + 1);
      }
    }
  }
  return imageBase64;
}

/**
 * Fast-path dimension reader for clean, un-wrapped PNG/JPEG base64 bodies.
 * Decodes only the encoded header (and IEND tail for PNG) without allocating a
 * full-image Buffer or invoking Sharp/Photon. Returns `undefined` when the
 * caller should fall back to full decoding (e.g., wrapped base64 or oversized
 * EXIF/APP segments exceeding the header slice).
 */
export function tryEncodedImageInfoOfBase64Body(
  base64Body: string,
  options?: { prevalidated?: boolean },
): ImageInfo | undefined {
  const prevalidated = options?.prevalidated === true;
  const len = base64Body.length;
  if (len < 24 || (!prevalidated && len % 4 === 1)) {
    return undefined;
  }

  // First 32 base64 chars = 24 raw bytes: covers PNG signature + IHDR & JPEG signature.
  const prefixSlice = base64Body.slice(0, pngHeaderBase64SliceLen);
  if (!prevalidated && !isValidBase64Slice(prefixSlice)) {
    return undefined;
  }
  const prefixBuf = Buffer.from(prefixSlice, 'base64');

  // PNG: 8-byte signature + 16-byte IHDR prefix holds width/height at bytes 16..23.
  // Verify the 12-byte IEND chunk at the tail so truncated PNGs are rejected.
  if (prefixBuf.length >= 24 && hasPngSignature(prefixBuf)) {
    const rawTailStart = Math.max(0, len - pngTailBase64SliceLen);
    const alignedTailStart = rawTailStart - (rawTailStart % 4);
    const tailSlice = base64Body.slice(alignedTailStart);
    if (!prevalidated && !isValidBase64Body(tailSlice)) {
      return undefined;
    }
    const tailBuf = Buffer.from(tailSlice, 'base64');
    if (
      tailBuf.length < pngIendChunk.length ||
      !tailBuf
        .subarray(tailBuf.length - pngIendChunk.length)
        .equals(pngIendChunk)
    ) {
      return undefined;
    }
    const width = prefixBuf.readUInt32BE(16);
    const height = prefixBuf.readUInt32BE(20);
    return width > 0 && height > 0 ? { width, height } : undefined;
  }

  // JPEG: decode a small 3KB header slice first (covers standard screenshots),
  // expanding to 48KB only if metadata segments precede the SOF marker.
  if (hasJpegSignature(prefixBuf)) {
    for (const maxSliceLen of [
      jpegHeaderSmallBase64SliceLen,
      jpegHeaderLargeBase64SliceLen,
    ]) {
      const rawSliceLen = Math.min(len, maxSliceLen);
      const alignedSliceLen =
        rawSliceLen === len ? len : rawSliceLen - (rawSliceLen % 4);
      const headerSlice =
        alignedSliceLen === len
          ? base64Body
          : base64Body.slice(0, alignedSliceLen);
      if (!prevalidated) {
        const isValidSlice =
          alignedSliceLen === len
            ? isValidBase64Body(headerSlice)
            : isValidBase64Slice(headerSlice);
        if (!isValidSlice) {
          return undefined;
        }
      }
      const headerBuf = Buffer.from(headerSlice, 'base64');
      try {
        return jpegInfoFromBuffer(headerBuf);
      } catch {
        if (alignedSliceLen === len) {
          return undefined;
        }
      }
    }
    return undefined;
  }

  return undefined;
}

const isJpegStartOfFrameMarker = (marker: number): boolean =>
  marker >= 0xc0 &&
  marker <= 0xcf &&
  marker !== 0xc4 &&
  marker !== 0xc8 &&
  marker !== 0xcc;

function jpegInfoFromBuffer(imageBuffer: Buffer): ImageInfo {
  let offset = 2;
  while (offset < imageBuffer.length) {
    if (imageBuffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }

    while (offset < imageBuffer.length && imageBuffer[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= imageBuffer.length) break;

    const marker = imageBuffer[offset];
    offset += 1;
    if (marker === 0xd9 || marker === 0xda) break;
    if (
      marker === 0x01 ||
      marker === 0xd8 ||
      (marker >= 0xd0 && marker <= 0xd7)
    ) {
      continue;
    }
    if (offset + 2 > imageBuffer.length) break;

    const segmentLength = imageBuffer.readUInt16BE(offset);
    if (segmentLength < 2 || offset + segmentLength > imageBuffer.length) break;
    if (isJpegStartOfFrameMarker(marker)) {
      if (segmentLength < 7) break;
      const height = imageBuffer.readUInt16BE(offset + 3);
      const width = imageBuffer.readUInt16BE(offset + 5);
      assert(width && height, 'Invalid image: cannot get width or height');
      return { width, height };
    }
    offset += segmentLength;
  }

  throw new Error('Invalid image: cannot get JPEG width or height');
}

/**
 * Reads PNG/JPEG dimensions from the encoded header without decoding pixels.
 * This is intended for validating already-decoded dimension hints before an
 * image transform; full image validation remains the decoder's responsibility.
 */
export function encodedImageInfoOfBuffer(imageBuffer: Buffer): ImageInfo {
  if (isValidPNGImageBuffer(imageBuffer)) {
    const width = imageBuffer.readUInt32BE(16);
    const height = imageBuffer.readUInt32BE(20);
    assert(width && height, 'Invalid image: cannot get width or height');
    return { width, height };
  }
  if (isValidJPEGImageBuffer(imageBuffer)) {
    return jpegInfoFromBuffer(imageBuffer);
  }
  throw new Error('Invalid image: unsupported format');
}

/**
 * Retrieves the dimensions of an image from a base64-encoded string
 *
 * @param imageBase64 - The base64-encoded image data
 * @returns A Promise that resolves to an object containing the width and height of the image
 * @throws Error if the image data is invalid
 */
export async function imageInfoOfBase64(
  imageBase64: string,
): Promise<ImageInfo> {
  const rawBody = stripImageDataUrlPrefix(imageBase64);
  let base64Data = rawBody;
  if (!isValidBase64Body(base64Data)) {
    base64Data = rawBody.replace(/\s/g, '');
    assert(base64Data, 'Invalid image: empty base64 data');
    assert(
      isValidBase64Body(base64Data),
      'Invalid image: malformed base64 data',
    );
  }

  // Fast path: decode only the encoded header (and IEND tail for PNG) without
  // allocating a full-image Buffer or invoking Sharp/Photon.
  const fastInfo = tryEncodedImageInfoOfBase64Body(base64Data, {
    prevalidated: true,
  });
  if (fastInfo) {
    return fastInfo;
  }

  const imageBuffer = Buffer.from(base64Data, 'base64');
  assert(isValidImageBuffer(imageBuffer), 'Invalid image: unsupported format');

  try {
    return encodedImageInfoOfBuffer(imageBuffer);
  } catch {
    // Fall back to full decoder for exotic valid images whose headers failed
    // lightweight parsing.
  }

  if (ifInNode) {
    let metadata;
    try {
      const Sharp = await getSharp();
      metadata = await Sharp(imageBuffer).metadata();
    } catch (error) {
      throw new Error(
        `Invalid image: failed to decode base64 data (${error instanceof Error ? error.message : String(error)})`,
        { cause: error },
      );
    }
    assert(
      metadata.width && metadata.height,
      'Invalid image: cannot get width or height',
    );
    return { width: metadata.width, height: metadata.height };
  }

  const { PhotonImage } = await getPhoton();
  let image: ReturnType<typeof PhotonImage.new_from_base64>;
  try {
    image = PhotonImage.new_from_base64(base64Data);
  } catch (error) {
    throw new Error(
      `Invalid image: failed to decode base64 data (${error instanceof Error ? error.message : String(error)})`,
      { cause: error },
    );
  }
  const width = image.get_width();
  const height = image.get_height();
  image.free();
  assert(width && height, 'Invalid image: cannot get width or height');
  return { width, height };
}

/**
 * Check if the Buffer is a valid PNG image
 * @param buffer The Buffer to check
 * @returns true if the Buffer is a valid PNG image, otherwise false
 */
export function isValidPNGImageBuffer(buffer: Buffer): boolean {
  // A PNG consists of the 8-byte signature followed by chunks and must end
  // with the 12-byte IEND chunk. Checking only the signature lets truncated
  // screenshots through, which then fail when sent to an image model.
  if (!buffer || buffer.length < 20 || !hasPngSignature(buffer)) {
    return false;
  }

  return buffer
    .subarray(buffer.length - pngIendChunk.length)
    .equals(pngIendChunk);
}

/**
 * Check if the Buffer is a valid JPEG image
 * @param buffer The Buffer to check
 * @returns true if the Buffer is a valid JPEG image, otherwise false
 */
export function isValidJPEGImageBuffer(buffer: Buffer): boolean {
  return Boolean(buffer && hasJpegSignature(buffer));
}

/**
 * Check if the Buffer is a valid image (PNG or JPEG)
 * @param buffer The Buffer to check
 * @returns true if the Buffer is a valid PNG or JPEG image, otherwise false
 */
export function isValidImageBuffer(buffer: Buffer): boolean {
  return isValidPNGImageBuffer(buffer) || isValidJPEGImageBuffer(buffer);
}

export interface ValidateScreenshotBufferOptions {
  label: string;
  minBufferSize?: number;
}

export function validateScreenshotBuffer(
  screenshotBuffer: Buffer | undefined,
  { label, minBufferSize = 0 }: ValidateScreenshotBufferOptions,
): asserts screenshotBuffer is Buffer {
  const bufferSize = screenshotBuffer?.length ?? 0;
  if (!screenshotBuffer || bufferSize === 0) {
    throw new Error(
      `${label} validation failed: buffer size ${bufferSize} bytes`,
    );
  }

  if (!isValidImageBuffer(screenshotBuffer)) {
    throw new Error(`${label} buffer has invalid image format`);
  }

  if (minBufferSize > 0 && bufferSize < minBufferSize) {
    throw new Error(
      `${label} validation failed: buffer size ${bufferSize} bytes (minimum: ${minBufferSize})`,
    );
  }
}
