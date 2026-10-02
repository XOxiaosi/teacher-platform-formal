import sharp from 'sharp';
import { decodeHeicToPng, HeicDecodeError } from './heic-decoder.js';

/**
 * Image preparation built on sharp 0.35.5 (Apache-2.0). Its platform libvips
 * packages are LGPL-3.0-or-later; see package-lock.json and the upstream
 * sharp-libvips third-party notices before redistributing the runtime image.
 * https://github.com/lovell/sharp
 */

export const DEFAULT_OCR_TILE_WIDTH = 2048;
export const DEFAULT_OCR_TILE_HEIGHT = 2048;
export const DEFAULT_OCR_TILE_OVERLAP = 128;
export const DEFAULT_OCR_MAX_TILE_BYTES = 32 * 1024 * 1024;
export const DEFAULT_OCR_MAX_INPUT_PIXELS = 268_402_689;
export const MAX_OCR_TILE_SIDE = 8192;

export type SupportedOcrImageMimeType = 'image/jpeg' | 'image/png' | 'image/heic' | 'image/heif';

export type ImagePreparationErrorCode =
  | 'invalid_image'
  | 'unsupported_format'
  | 'mime_type_mismatch'
  | 'multi_frame_image'
  | 'pixel_limit_exceeded'
  | 'invalid_options'
  | 'tile_too_large'
  | 'tile_processing_failed';

/** Explicit preparation failure. The input Buffer is never modified by this module. */
export class ImagePreparationError extends Error {
  constructor(readonly code: ImagePreparationErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ImagePreparationError';
  }
}

export interface ImagePreparationInput {
  /** Original bytes owned by the caller; this module reads but never mutates them. */
  content: Buffer;
  mimeType: string;
}

export interface ImagePreparationOptions {
  /** Maximum output tile dimensions; never used to resize source pixels. */
  tileWidth?: number;
  tileHeight?: number;
  /** Shared pixels between neighboring tiles to preserve text near cut lines. */
  overlapPixels?: number;
  /** Encoded PNG byte limit for each yielded tile (e.g. provider inline limit). */
  maxTileBytes?: number;
  /** Sharp's default decompression safety cap, surfaced as an explicit failure. */
  maxInputPixels?: number;
}

export interface PreparedOcrImageTile {
  /** Zero-based, row-major order. */
  index: number;
  row: number;
  column: number;
  /** Crop position in the EXIF-auto-oriented source image. */
  left: number;
  top: number;
  width: number;
  height: number;
  /** Full EXIF-auto-oriented source dimensions. */
  sourceWidth: number;
  sourceHeight: number;
  totalTiles: number;
  mimeType: 'image/png';
  /** One tile only; callers should consume and release it before requesting the next. */
  content: Buffer;
}

export interface PreparedOcrImage {
  /** Full EXIF-auto-oriented source dimensions, before tiling. */
  width: number;
  height: number;
  tileWidth: number;
  tileHeight: number;
  overlapPixels: number;
  columns: number;
  rows: number;
  totalTiles: number;
  /**
   * Lazily encodes at most one PNG tile per iteration step. If iteration throws,
   * any earlier tiles are partial work and must not be treated as complete OCR.
   */
  tiles(): AsyncGenerator<PreparedOcrImageTile, void, undefined>;
}

interface NormalizedOptions {
  tileWidth: number;
  tileHeight: number;
  overlapPixels: number;
  maxTileBytes: number;
  maxInputPixels: number;
}

function positiveInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new ImagePreparationError('invalid_options', `${name} 必须是正整数`);
  }
  return value;
}

function normalizeOptions(options: ImagePreparationOptions): NormalizedOptions {
  const tileWidth = positiveInteger(options.tileWidth ?? DEFAULT_OCR_TILE_WIDTH, 'tileWidth');
  const tileHeight = positiveInteger(options.tileHeight ?? DEFAULT_OCR_TILE_HEIGHT, 'tileHeight');
  const overlapPixels = options.overlapPixels ?? DEFAULT_OCR_TILE_OVERLAP;
  const maxTileBytes = positiveInteger(options.maxTileBytes ?? DEFAULT_OCR_MAX_TILE_BYTES, 'maxTileBytes');
  const maxInputPixels = positiveInteger(options.maxInputPixels ?? DEFAULT_OCR_MAX_INPUT_PIXELS, 'maxInputPixels');
  if (tileWidth > MAX_OCR_TILE_SIDE || tileHeight > MAX_OCR_TILE_SIDE) {
    throw new ImagePreparationError('invalid_options', `tileWidth/tileHeight 不能超过 ${MAX_OCR_TILE_SIDE}`);
  }
  if (!Number.isSafeInteger(overlapPixels) || overlapPixels < 0 || overlapPixels >= Math.min(tileWidth, tileHeight)) {
    throw new ImagePreparationError('invalid_options', 'overlapPixels 必须是非负整数，且小于 tileWidth/tileHeight');
  }
  return { tileWidth, tileHeight, overlapPixels, maxTileBytes, maxInputPixels };
}

function axisTileCount(length: number, tileExtent: number, overlap: number): number {
  if (length <= tileExtent) return 1;
  return Math.ceil((length - tileExtent) / (tileExtent - overlap)) + 1;
}

function axisTileStart(index: number, count: number, length: number, tileExtent: number): number {
  if (count === 1) return 0;
  // Even placement avoids a tiny final sliver tile while keeping every adjacent
  // overlap at least as large as the configured overlap.
  return Math.floor(index * (length - tileExtent) / (count - 1));
}

/**
 * Inspects a single JPEG/PNG/HEIC and returns a lazy, row-major full-coverage tile plan.
 * EXIF orientation is applied before crop coordinates are calculated. Each tile
 * is encoded as lossless PNG and is never resized. HEIC/HEIF decoding requires
 * the pinned local libheif/libde265 runtime; unsupported page/sequence and
 * resource-limit failures are explicit so the caller can preserve the original.
 */
export async function prepareOcrImage(
  input: ImagePreparationInput,
  providedOptions: ImagePreparationOptions = {},
): Promise<PreparedOcrImage> {
  const options = normalizeOptions(providedOptions);
  if (!input || !Buffer.isBuffer(input.content) || input.content.length === 0) {
    throw new ImagePreparationError('invalid_image', '图片内容为空或无效；原件未修改');
  }

  if (typeof input.mimeType !== 'string') {
    throw new ImagePreparationError('invalid_image', '图片 MIME 类型缺失或无效；原件未修改');
  }
  const declaredMime = input.mimeType.trim().toLowerCase();
  const isHeic = declaredMime === 'image/heic' || declaredMime === 'image/heif';
  if (declaredMime !== 'image/jpeg' && declaredMime !== 'image/png' && !isHeic) {
    throw new ImagePreparationError('unsupported_format', '图片预处理当前只支持 JPEG、PNG 和 HEIC/HEIF');
  }

  let sourceContent = input.content;
  let expectedFormat: string;
  if (isHeic) {
    try {
      const decoded = await decodeHeicToPng(input.content, { maxPixels: options.maxInputPixels });
      sourceContent = decoded.content;
      expectedFormat = 'png';
    } catch (error) {
      if (error instanceof HeicDecodeError) {
        throw new ImagePreparationError(error.code, error.message, { cause: error });
      }
      throw new ImagePreparationError('tile_processing_failed', 'HEIC图片预处理失败；原件未修改', { cause: error });
    }
  } else {
    expectedFormat = declaredMime === 'image/jpeg' ? 'jpeg' : 'png';
  }

  let metadata: sharp.Metadata;
  try {
    // Read only container metadata first, then enforce our own pixel limit so the
    // caller receives the stable pixel_limit_exceeded error before decode starts.
    metadata = await sharp(sourceContent).metadata();
  } catch (error) {
    throw new ImagePreparationError('invalid_image', '图片格式或元数据无法读取；原件未修改', { cause: error });
  }

  if (metadata.format !== expectedFormat) {
    throw new ImagePreparationError('mime_type_mismatch', '图片内容格式与声明的 MIME 类型不一致；原件未修改');
  }
  if (metadata.pages !== undefined && metadata.pages > 1) {
    throw new ImagePreparationError('multi_frame_image', '多帧/多页图片当前不能完整处理；原件未修改');
  }
  if (!Number.isSafeInteger(metadata.width) || !Number.isSafeInteger(metadata.height)
    || metadata.width < 1 || metadata.height < 1) {
    throw new ImagePreparationError('invalid_image', '图片尺寸无效；原件未修改');
  }
  const pixelCount = metadata.width * metadata.height;
  if (!Number.isSafeInteger(pixelCount) || pixelCount > options.maxInputPixels) {
    throw new ImagePreparationError('pixel_limit_exceeded', `图片像素数超过当前安全处理上限 ${options.maxInputPixels}；原件未修改`);
  }

  const width = metadata.autoOrient.width;
  const height = metadata.autoOrient.height;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
    throw new ImagePreparationError('invalid_image', 'EXIF 自动方向后的图片尺寸无效；原件未修改');
  }

  const tileWidth = Math.min(options.tileWidth, width);
  const tileHeight = Math.min(options.tileHeight, height);
  const columns = axisTileCount(width, tileWidth, options.overlapPixels);
  const rows = axisTileCount(height, tileHeight, options.overlapPixels);
  const totalTiles = columns * rows;
  if (!Number.isSafeInteger(totalTiles) || totalTiles < 1) {
    throw new ImagePreparationError('pixel_limit_exceeded', '图片分块数量超出安全范围；原件未修改');
  }

  return {
    width,
    height,
    tileWidth,
    tileHeight,
    overlapPixels: options.overlapPixels,
    columns,
    rows,
    totalTiles,
    async *tiles(): AsyncGenerator<PreparedOcrImageTile, void, undefined> {
      let index = 0;
      for (let row = 0; row < rows; row += 1) {
        const top = axisTileStart(row, rows, height, tileHeight);
        const heightOfTile = Math.min(tileHeight, height - top);
        for (let column = 0; column < columns; column += 1) {
          const left = axisTileStart(column, columns, width, tileWidth);
          const widthOfTile = Math.min(tileWidth, width - left);
          let encoded: { data: Buffer; info: sharp.OutputInfo };
          try {
            const pipeline = sharp(sourceContent, { limitInputPixels: options.maxInputPixels })
              .rotate()
              .extract({ left, top, width: widthOfTile, height: heightOfTile });
            // libvips otherwise emits 8-bit PNG by default, silently discarding
            // precision from 10/12-bit HEIC decoded into 16-bit PNG.
            if (metadata.depth === 'ushort') pipeline.toColourspace('rgb16');
            encoded = await pipeline
              .png({ compressionLevel: 6, adaptiveFiltering: false })
              .toBuffer({ resolveWithObject: true });
          } catch (error) {
            throw new ImagePreparationError('tile_processing_failed', `第 ${index + 1}/${totalTiles} 个图片分块处理失败；原件未修改`, { cause: error });
          }
          if (encoded.info.format !== 'png' || encoded.info.width !== widthOfTile || encoded.info.height !== heightOfTile) {
            throw new ImagePreparationError('tile_processing_failed', `第 ${index + 1}/${totalTiles} 个图片分块尺寸校验失败；原件未修改`);
          }
          if (encoded.data.length > options.maxTileBytes) {
            throw new ImagePreparationError('tile_too_large', `第 ${index + 1}/${totalTiles} 个 PNG 分块超过 ${options.maxTileBytes} 字节；未缩小图片，原件未修改`);
          }
          yield {
            index,
            row,
            column,
            left,
            top,
            width: widthOfTile,
            height: heightOfTile,
            sourceWidth: width,
            sourceHeight: height,
            totalTiles,
            mimeType: 'image/png',
            content: encoded.data,
          };
          index += 1;
        }
      }
    },
  };
}
