import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  decodeHeicToPng,
  type HeicDecoderOptions,
} from '../../../src/shared/platform-services/ocr/heic-decoder.js';

const probeSuccess = {
  ok: true,
  width: 4,
  height: 3,
  bitDepth: 10,
  alpha: true,
  depthImage: true,
  auxiliaryImages: 2,
};

function fakeProbe(value: unknown) {
  const encoded = JSON.stringify(JSON.stringify(value));
  return {
    command: process.execPath,
    args: (inputPath: string) => ['-e', `process.stdout.write(${encoded})`, inputPath],
  };
}

function fakeDecoder(inputFixture: string) {
  return {
    command: process.execPath,
    args: (inputPath: string, outputPath: string) => [
      '-e',
      "require('node:fs').copyFileSync(process.argv[1], process.argv[2])",
      inputFixture,
      outputPath,
      inputPath,
    ],
  };
}

async function withFixtureDirectory<T>(run: (directory: string, pngPath: string) => Promise<T>): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), 'teacher-heic-test-'));
  const pngPath = join(directory, 'decoded-fixture.png');
  const png = await sharp({
    create: { width: 4, height: 3, channels: 4, background: { r: 90, g: 120, b: 40, alpha: 0.4 } },
  }).png().toBuffer();
  await writeFile(pngPath, png);
  try {
    return await run(directory, pngPath);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function options(directory: string, pngPath: string, overrides: Partial<HeicDecoderOptions> = {}): HeicDecoderOptions {
  return {
    maxPixels: 100,
    tempRoot: directory,
    probeCommand: fakeProbe(probeSuccess),
    decoderCommand: fakeDecoder(pngPath),
    ...overrides,
  };
}

describe('HEIC native decoder process boundary', () => {
  it('preserves preflight metadata and decoded PNG bytes, then removes its private temp directory', async () => {
    await withFixtureDirectory(async (directory, pngPath) => {
      const original = Buffer.from('synthetic-heic-input');
      const decoded = await decodeHeicToPng(original, options(directory, pngPath));

      expect(decoded).toMatchObject({
        width: 4,
        height: 3,
        bitDepth: 10,
        hasAlpha: true,
        hasDepthImage: true,
        auxiliaryImageCount: 2,
      });
      expect(decoded.content).toEqual(await readFile(pngPath));
      expect(await readdir(directory)).toEqual(['decoded-fixture.png']);
      expect(original).toEqual(Buffer.from('synthetic-heic-input'));
    });
  });

  it('rejects sequences and multiple-image containers before starting the decoder', async () => {
    await withFixtureDirectory(async (directory, pngPath) => {
      let decoderStarted = false;
      await expect(decodeHeicToPng(Buffer.from('synthetic'), options(directory, pngPath, {
        probeCommand: fakeProbe({ ok: false, code: 'multi_frame_image' }),
        decoderCommand: {
          command: process.execPath,
          args: () => { decoderStarted = true; return ['-e', 'process.exit(0)']; },
        },
      }))).rejects.toMatchObject({ code: 'multi_frame_image' });
      expect(decoderStarted).toBe(false);
      expect(await readdir(directory)).toEqual(['decoded-fixture.png']);
    });
  });

  it('enforces the source pixel limit before decode and removes files after native failure', async () => {
    await withFixtureDirectory(async (directory, pngPath) => {
      let decoderStarted = false;
      await expect(decodeHeicToPng(Buffer.from('synthetic'), options(directory, pngPath, {
        maxPixels: 11,
        decoderCommand: {
          command: process.execPath,
          args: () => { decoderStarted = true; return ['-e', 'process.exit(0)']; },
        },
      }))).rejects.toMatchObject({ code: 'pixel_limit_exceeded' });
      expect(decoderStarted).toBe(false);
      expect(await readdir(directory)).toEqual(['decoded-fixture.png']);

      await expect(decodeHeicToPng(Buffer.from('synthetic'), options(directory, pngPath, {
        decoderCommand: {
          command: process.execPath,
          args: () => ['-e', "process.stderr.write('decode failed'); process.exit(7)"],
        },
      }))).rejects.toMatchObject({ code: 'tile_processing_failed' });
      expect(await readdir(directory)).toEqual(['decoded-fixture.png']);
    });
  });

  it('kills a decoder that exceeds its timeout and cleans up after termination', async () => {
    await withFixtureDirectory(async (directory, pngPath) => {
      await expect(decodeHeicToPng(Buffer.from('synthetic'), options(directory, pngPath, {
        timeoutMs: 150,
        decoderCommand: {
          command: process.execPath,
          args: () => ['-e', 'setInterval(() => {}, 1000)'],
        },
      }))).rejects.toMatchObject({ code: 'tile_processing_failed' });
      expect(await readdir(directory)).toEqual(['decoded-fixture.png']);
    });
  });

  it('bounds decoded output bytes without resizing the original image', async () => {
    await withFixtureDirectory(async (directory, pngPath) => {
      await expect(decodeHeicToPng(Buffer.from('synthetic'), options(directory, pngPath, {
        maxDecodedPngBytes: 32,
      }))).rejects.toMatchObject({ code: 'pixel_limit_exceeded' });
      expect(await readdir(directory)).toEqual(['decoded-fixture.png']);
    });
  });
});
