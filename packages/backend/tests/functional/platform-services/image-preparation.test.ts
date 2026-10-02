import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { prepareOcrImage } from '../../../src/shared/platform-services/ocr/image-preparation.js';

async function createPatternPng(width: number, height: number): Promise<Buffer> {
  const pixels = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      pixels[offset] = (x * 23 + y * 3) % 256;
      pixels[offset + 1] = (y * 29 + x * 5) % 256;
      pixels[offset + 2] = (x * 11 + y * 17) % 256;
      pixels[offset + 3] = 255;
    }
  }
  return sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

describe('OCR image preparation', () => {
  it('preserves 16-bit pixel depth when yielding PNG tiles', async () => {
    const width = 3;
    const height = 2;
    const sourcePixels = Uint16Array.from([
      0x1234, 0xabcd, 0x55aa, 0x89ab, 0xcdef, 0x4371,
      0x9abc, 0x7654, 0xfe12, 0x1023, 0x8877, 0x6543,
      0xdead, 0xbeef, 0x1357, 0x2468, 0x9876, 0xfedc,
    ]);
    const content = await sharp(sourcePixels, {
      raw: { width, height, channels: 3 },
    }).toColourspace('rgb16').png().toBuffer();
    expect((await sharp(content).metadata()).depth).toBe('ushort');
    const sourcePixels16 = await sharp(content).toColourspace('rgb16').raw({ depth: 'ushort' }).toBuffer();

    const prepared = await prepareOcrImage({ content, mimeType: 'image/png' });
    const iterator = prepared.tiles();
    const { value: tile, done } = await iterator.next();
    expect(done).toBe(false);
    expect((await sharp(tile!.content).metadata()).depth).toBe('ushort');
    const decodedTile = await sharp(tile!.content).toColourspace('rgb16').raw({ depth: 'ushort' }).toBuffer();
    expect(decodedTile).toEqual(sourcePixels16);
  });

  it('lazily yields lossless PNG tiles in row-major order with full overlapping coverage', async () => {
    const content = await createPatternPng(11, 9);
    const original = Buffer.from(content);
    const source = await sharp(content).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const prepared = await prepareOcrImage(
      { content, mimeType: 'image/png' },
      { tileWidth: 4, tileHeight: 4, overlapPixels: 1 },
    );

    expect(prepared).toMatchObject({
      width: 11, height: 9, tileWidth: 4, tileHeight: 4,
      overlapPixels: 1, columns: 4, rows: 3, totalTiles: 12,
    });

    const coverage = Array.from({ length: prepared.height }, () => Array<number>(prepared.width).fill(0));
    const tiles = [];
    for await (const tile of prepared.tiles()) {
      tiles.push(tile);
      expect(tile.index).toBe(tiles.length - 1);
      expect(tile.row).toBe(Math.floor(tile.index / prepared.columns));
      expect(tile.column).toBe(tile.index % prepared.columns);
      expect(tile.mimeType).toBe('image/png');

      const decoded = await sharp(tile.content).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      expect(decoded.info).toMatchObject({ width: tile.width, height: tile.height, channels: 4 });
      for (let y = 0; y < tile.height; y += 1) {
        for (let x = 0; x < tile.width; x += 1) {
          const sourceOffset = ((tile.top + y) * prepared.width + tile.left + x) * 4;
          const tileOffset = (y * tile.width + x) * 4;
          expect(decoded.data.subarray(tileOffset, tileOffset + 4))
            .toEqual(source.data.subarray(sourceOffset, sourceOffset + 4));
          coverage[tile.top + y]![tile.left + x] += 1;
        }
      }
    }

    expect(tiles.map(({ left, top }) => [left, top])).toEqual([
      [0, 0], [2, 0], [4, 0], [7, 0],
      [0, 2], [2, 2], [4, 2], [7, 2],
      [0, 5], [2, 5], [4, 5], [7, 5],
    ]);
    expect(coverage.flat().every((count) => count > 0)).toBe(true);
    expect(coverage.flat().some((count) => count > 1)).toBe(true);
    expect(content).toEqual(original);
  });

  it('applies EXIF orientation before calculating dimensions and tile coordinates', async () => {
    const pixels = Buffer.from([
      250, 10, 20, 255, 20, 240, 30, 255, 30, 40, 230, 255,
      210, 220, 40, 255, 50, 60, 200, 255, 180, 70, 190, 255,
    ]);
    const jpeg = await sharp(pixels, { raw: { width: 3, height: 2, channels: 4 } })
      .jpeg({ quality: 100, chromaSubsampling: '4:4:4' })
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const expected = await sharp(jpeg).rotate().ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const prepared = await prepareOcrImage(
      { content: jpeg, mimeType: 'image/jpeg' },
      { tileWidth: 2, tileHeight: 3, overlapPixels: 0 },
    );

    expect(prepared).toMatchObject({ width: 2, height: 3, columns: 1, rows: 1, totalTiles: 1 });
    const tiles = [];
    for await (const tile of prepared.tiles()) tiles.push(tile);
    const [tile] = tiles;
    const actual = await sharp(tile!.content).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect(actual.data).toEqual(expected.data);
  });

  it('rejects unsupported MIME, mismatched content, corrupt bytes, and source pixel limits explicitly', async () => {
    const png = await createPatternPng(3, 2);
    await expect(prepareOcrImage({ content: Buffer.from('not a supported image'), mimeType: 'image/tiff' }))
      .rejects.toMatchObject({ code: 'unsupported_format' });
    await expect(prepareOcrImage({ content: png, mimeType: 'image/jpeg' }))
      .rejects.toMatchObject({ code: 'mime_type_mismatch' });
    await expect(prepareOcrImage({ content: Buffer.from('not an image'), mimeType: 'image/png' }))
      .rejects.toMatchObject({ code: 'invalid_image' });
    await expect(prepareOcrImage({ content: png, mimeType: 'image/png' }, { maxInputPixels: 5 }))
      .rejects.toMatchObject({ code: 'pixel_limit_exceeded' });
  });

  it('fails a tile that exceeds the configured byte limit without reducing its dimensions', async () => {
    const content = await createPatternPng(8, 8);
    const prepared = await prepareOcrImage(
      { content, mimeType: 'image/png' },
      { tileWidth: 8, tileHeight: 8, overlapPixels: 0, maxTileBytes: 1 },
    );
    const iterator = prepared.tiles();

    await expect(iterator.next()).rejects.toMatchObject({
      code: 'tile_too_large',
      message: expect.stringContaining('未缩小图片'),
    });
  });

  it('rejects invalid overlap settings before preparing image data', async () => {
    await expect(prepareOcrImage(
      { content: await createPatternPng(2, 2), mimeType: 'image/png' },
      { tileWidth: 4, tileHeight: 4, overlapPixels: 4 },
    )).rejects.toMatchObject({ code: 'invalid_options' });
  });
});
