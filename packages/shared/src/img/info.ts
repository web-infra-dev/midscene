import assert from 'node:assert';
import { Buffer } from 'node:buffer';
import type { Size } from '../types';
import { ifInNode } from '../utils';
import getPhoton from './get-photon';
import getSharp from './get-sharp';

export interface ImageInfo extends Size {}

const BASE64_WHITESPACE_RE = /\s/;
const VALID_BASE64_BODY_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const VALID_BASE64_SLICE_RE = /^[A-Za-z0-9+/]+$/;
const DATA_URL_IMAGE_PREFIX_RE = /^data:image\/[a-zA-Z0-9.+-]+;base64,/i;
const PNG_IEND_CHUNK = Buffer.from([
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);
// Progressive JPEG header slice sizes:
// - 4,096 base64 chars (~3KB) reaches SOF in standard screenshots immediately.
// - 65,536 base64 chars (~48KB) covers screenshots with EXIF/ICC metadata.
const JPEG_HEADER_SMALL_BASE64_SLICE_LEN = 4096;
const JPEG_HEADER_LARGE_BASE64_SLICE_LEN = 65536;
const PNG_HEADER_BASE64_SLICE_LEN = 32;
const PNG_TAIL_BASE64_SLICE_LEN = 24;

function hasAsciiWhitespace(value: string): boolean {
  return (
    value.indexOf('\n') !== -1 ||
    value.indexOf('\r') !== -1 ||
    value.indexOf(' ') !== -1 ||
    value.indexOf('\t') !== -1
  );
}

function stripImageDataUrlPrefix(imageBase64: string): string {
  if (imageBase64.startsWith('data:')) {
    const commaIdx = imageBase64.indexOf(',');
    if (commaIdx !== -1 && commaIdx < 64) {
      const prefix = imageBase64.slice(0, commaIdx + 1);
      if (DATA_URL_IMAGE_PREFIX_RE.test(prefix)) {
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
): ImageInfo | undefined {
  const len = base64Body.length;
  if (len < 24 || len % 4 === 1) {
    return undefined;
  }

  // Quick prefix check (first 32 base64 chars = 24 raw bytes: covers PNG sig + IHDR & JPEG sig).
  const prefixSlice = base64Body.slice(0, PNG_HEADER_BASE64_SLICE_LEN);
  if (
    BASE64_WHITESPACE_RE.test(prefixSlice) ||
    !VALID_BASE64_SLICE_RE.test(prefixSlice)
  ) {
    return undefined;
  }
  const prefixBuf = Buffer.from(prefixSlice, 'base64');

  // PNG: 8-byte signature + 16-byte IHDR prefix holds width/height at bytes 16..23.
  // Verify the 12-byte IEND chunk at the tail so truncated PNGs are rejected.
  if (
    prefixBuf.length >= 24 &&
    prefixBuf[0] === 0x89 &&
    prefixBuf[1] === 0x50 &&
    prefixBuf[2] === 0x4e &&
    prefixBuf[3] === 0x47 &&
    prefixBuf[4] === 0x0d &&
    prefixBuf[5] === 0x0a &&
    prefixBuf[6] === 0x1a &&
    prefixBuf[7] === 0x0a
  ) {
    const rawTailStart = Math.max(0, len - PNG_TAIL_BASE64_SLICE_LEN);
    const alignedTailStart = rawTailStart - (rawTailStart % 4);
    const tailSlice = base64Body.slice(alignedTailStart);
    if (
      BASE64_WHITESPACE_RE.test(tailSlice) ||
      !VALID_BASE64_BODY_RE.test(tailSlice)
    ) {
      return undefined;
    }
    const tailBuf = Buffer.from(tailSlice, 'base64');
    if (
      tailBuf.length < PNG_IEND_CHUNK.length ||
      !tailBuf
        .subarray(tailBuf.length - PNG_IEND_CHUNK.length)
        .equals(PNG_IEND_CHUNK)
    ) {
      return undefined;
    }
    const width = prefixBuf.readUInt32BE(16);
    const height = prefixBuf.readUInt32BE(20);
    if (width > 0 && height > 0) {
      return { width, height };
    }
    return undefined;
  }

  // JPEG: decode a small 3KB header slice first (covers standard screenshots),
  // expanding to 48KB only if metadata segments precede the SOF marker.
  if (
    prefixBuf.length >= 3 &&
    prefixBuf[0] === 0xff &&
    prefixBuf[1] === 0xd8 &&
    prefixBuf[2] === 0xff
  ) {
    for (const maxSliceLen of [
      JPEG_HEADER_SMALL_BASE64_SLICE_LEN,
      JPEG_HEADER_LARGE_BASE64_SLICE_LEN,
    ]) {
      const rawSliceLen = Math.min(len, maxSliceLen);
      const alignedSliceLen =
        rawSliceLen === len ? len : rawSliceLen - (rawSliceLen % 4);
      const headerSlice =
        alignedSliceLen === len
          ? base64Body
          : base64Body.slice(0, alignedSliceLen);
      if (hasAsciiWhitespace(headerSlice)) {
        return undefined;
      }
      const isValidSlice =
        alignedSliceLen === len
          ? VALID_BASE64_BODY_RE.test(headerSlice)
          : VALID_BASE64_SLICE_RE.test(headerSlice);
      if (!isValidSlice) {
        return undefined;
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

  // Fast path for clean PNG/JPEG base64: decode only the header (and IEND tail
  // for PNG) instead of regex-scanning & decoding the entire image + Sharp.
  const fastInfo = tryEncodedImageInfoOfBase64Body(rawBody);
  if (fastInfo) {
    return fastInfo;
  }

  const base64Data = BASE64_WHITESPACE_RE.test(rawBody)
    ? rawBody.replace(/\s/g, '')
    : rawBody;
  assert(base64Data, 'Invalid image: empty base64 data');
  assert(
    VALID_BASE64_BODY_RE.test(base64Data) && base64Data.length % 4 !== 1,
    'Invalid image: malformed base64 data',
  );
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
  if (!buffer || buffer.length < 20) {
    return false;
  }

  // Check PNG signature (8 bytes): 89 50 4E 47 0D 0A 1A 0A
  // This is more robust than just checking the first 4 bytes
  const isPNG =
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a;

  if (!isPNG) {
    return false;
  }

  return (
    buffer.length >= PNG_IEND_CHUNK.length &&
    buffer
      .subarray(buffer.length - PNG_IEND_CHUNK.length)
      .equals(PNG_IEND_CHUNK)
  );
}

/**
 * Check if the Buffer is a valid JPEG image
 * @param buffer The Buffer to check
 * @returns true if the Buffer is a valid JPEG image, otherwise false
 */
export function isValidJPEGImageBuffer(buffer: Buffer): boolean {
  if (!buffer || buffer.length < 3) {
    return false;
  }

  // Check JPEG signature (3 bytes): FF D8 FF
  return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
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
