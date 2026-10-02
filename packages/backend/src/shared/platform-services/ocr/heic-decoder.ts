import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';

export const DEFAULT_HEIC_DECODER_TIMEOUT_MS = 60_000;
export const DEFAULT_HEIC_MAX_DECODED_PNG_BYTES = 512 * 1024 * 1024;

export type HeicDecodeFailureCode =
  | 'invalid_image'
  | 'multi_frame_image'
  | 'pixel_limit_exceeded'
  | 'tile_processing_failed';

export class HeicDecodeError extends Error {
  constructor(readonly code: HeicDecodeFailureCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'HeicDecodeError';
  }
}

export interface DecodedHeicImage {
  content: Buffer;
  width: number;
  height: number;
  bitDepth: number | null;
  hasAlpha: boolean;
  hasDepthImage: boolean;
  auxiliaryImageCount: number;
}

interface ProbeSuccess {
  ok: true;
  width: number;
  height: number;
  bitDepth: number;
  alpha: boolean;
  depthImage: boolean;
  auxiliaryImages: number;
}

interface ProbeFailure {
  ok: false;
  code: string;
}

interface NativeCommand {
  command: string;
  /** Test seam; production commands use the fixed upstream CLI argument list. */
  args?: (inputPath: string, outputPath: string) => string[];
}

export interface HeicDecoderOptions {
  maxPixels: number;
  timeoutMs?: number;
  maxDecodedPngBytes?: number;
  tempRoot?: string;
  /** Test seams for process failure and cleanup checks. Leave unset in production. */
  probeCommand?: NativeCommand;
  decoderCommand?: NativeCommand;
}

function nativeRuntimeRoot(): string {
  const configured = process.env.HEIC_NATIVE_DIR?.trim();
  if (configured) return resolve(configured);
  const platform = process.platform === 'win32' ? 'windows' : process.platform;
  const cwd = resolve(process.cwd());
  const backendRoot = cwd.endsWith(join('packages', 'backend')) ? cwd : resolve(cwd, 'packages/backend');
  return resolve(backendRoot, '../../.local/heic-native/out', `${platform}-${process.arch}`);
}

function nativeCommand(name: 'heic-probe' | 'heif-dec'): string {
  const suffix = process.platform === 'win32' ? '.exe' : '';
  return join(nativeRuntimeRoot(), 'bin', `${name}${suffix}`);
}

function nativeEnvironment(): NodeJS.ProcessEnv {
  const root = nativeRuntimeRoot();
  const bin = join(root, 'bin');
  const lib = join(root, 'lib');
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH ?? ''}` };
  if (process.platform !== 'win32') {
    env.LD_LIBRARY_PATH = `${lib}${delimiter}${process.env.LD_LIBRARY_PATH ?? ''}`;
  }
  return env;
}

function fail(code: HeicDecodeFailureCode, message: string, cause?: unknown): HeicDecodeError {
  return new HeicDecodeError(code, message, cause === undefined ? undefined : { cause });
}

function parseProbe(stdout: string): ProbeSuccess {
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch (error) {
    throw fail('tile_processing_failed', 'HEIC预检工具返回了无效结果', error);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw fail('tile_processing_failed', 'HEIC预检工具返回了无效结果');
  }
  const result = value as ProbeSuccess | ProbeFailure;
  if (result.ok === false) {
    if (result.code === 'multi_frame_image') {
      throw fail('multi_frame_image', 'HEIC包含动态序列或多个主图；为避免漏页，本次未提交识别');
    }
    if (result.code === 'invalid_image') {
      throw fail('invalid_image', 'HEIC文件无法读取或结构损坏；原件未修改');
    }
    throw fail('tile_processing_failed', 'HEIC解码工具未就绪或无法读取图片；原件未修改');
  }
  if (result.ok !== true
    || !Number.isSafeInteger(result.width) || result.width < 1
    || !Number.isSafeInteger(result.height) || result.height < 1
    || !Number.isSafeInteger(result.bitDepth)
    || typeof result.alpha !== 'boolean'
    || typeof result.depthImage !== 'boolean'
    || !Number.isSafeInteger(result.auxiliaryImages) || result.auxiliaryImages < 0) {
    throw fail('tile_processing_failed', 'HEIC预检工具返回了不完整结果');
  }
  return result;
}

async function runNativeCommand(
  command: string,
  args: string[],
  options: { timeoutMs: number; stdoutLimit: number; watchedFile?: string; watchedFileLimit?: number },
): Promise<string> {
  return await new Promise((resolvePromise, rejectPromise) => {
    let stdout = '';
    let stderr = '';
    let forcedFailure: HeicDecodeError | undefined;
    let settled = false;
    let checkingOutput = false;
    let timeout: NodeJS.Timeout | undefined;
    let forceKill: NodeJS.Timeout | undefined;
    let outputPoll: NodeJS.Timeout | undefined;
    const child = spawn(command, args, {
      cwd: options.watchedFile ? dirname(options.watchedFile) : undefined,
      env: nativeEnvironment(),
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const clearMonitors = (): void => {
      if (timeout) clearTimeout(timeout);
      if (forceKill) clearTimeout(forceKill);
      if (outputPoll) clearInterval(outputPoll);
    };
    const killFor = (error: HeicDecodeError): void => {
      if (forcedFailure) return;
      forcedFailure = error;
      child.kill(process.platform === 'win32' ? undefined : 'SIGTERM');
      forceKill = setTimeout(() => child.kill('SIGKILL'), 250);
    };

    timeout = setTimeout(() => {
      killFor(fail('tile_processing_failed', 'HEIC解码超过安全处理时限；原件未修改'));
    }, options.timeoutMs);

    if (options.watchedFile && options.watchedFileLimit) {
      outputPoll = setInterval(() => {
        if (checkingOutput || forcedFailure) return;
        checkingOutput = true;
        void stat(options.watchedFile!).then((info) => {
          if (info.size > options.watchedFileLimit!) {
            killFor(fail('pixel_limit_exceeded', 'HEIC解码后的PNG超过当前安全处理上限；未缩小图片，原件未修改'));
          }
        }).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') {
            killFor(fail('tile_processing_failed', 'HEIC解码输出无法检查；原件未修改', error));
          }
        }).finally(() => {
          checkingOutput = false;
        });
      }, 40);
    }

    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      if (stdout.length + chunk.length > options.stdoutLimit) {
        killFor(fail('tile_processing_failed', 'HEIC解码工具输出超出安全范围；原件未修改'));
        return;
      }
      stdout += chunk;
    });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      if (stderr.length < 8_192) stderr += chunk.slice(0, 8_192 - stderr.length);
    });
    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      clearMonitors();
      rejectPromise(forcedFailure ?? fail('tile_processing_failed', 'HEIC解码工具无法启动；原件未修改', error));
    });
    child.once('close', (exitCode) => {
      if (settled) return;
      settled = true;
      clearMonitors();
      if (forcedFailure) {
        rejectPromise(forcedFailure);
      } else if (exitCode !== 0) {
        rejectPromise(fail('tile_processing_failed', 'HEIC解码工具处理失败；原件未修改', stderr.slice(0, 1_000)));
      } else {
        resolvePromise(stdout);
      }
    });
  });
}

/**
 * Decodes a single still HEIC/HEIF primary image with the locally built,
 * dynamically linked libheif/libde265 tools. Temporary source and output files
 * are removed on success, malformed input, timeout, and subprocess failure.
 */
export async function decodeHeicToPng(content: Buffer, options: HeicDecoderOptions): Promise<DecodedHeicImage> {
  if (!Buffer.isBuffer(content) || content.length === 0) {
    throw fail('invalid_image', '图片内容为空或无效；原件未修改');
  }
  if (!Number.isSafeInteger(options.maxPixels) || options.maxPixels < 1) {
    throw fail('tile_processing_failed', 'HEIC图片像素限制配置无效');
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_HEIC_DECODER_TIMEOUT_MS;
  const maxDecodedPngBytes = options.maxDecodedPngBytes ?? DEFAULT_HEIC_MAX_DECODED_PNG_BYTES;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1
    || !Number.isSafeInteger(maxDecodedPngBytes) || maxDecodedPngBytes < 1) {
    throw fail('tile_processing_failed', 'HEIC解码安全限制配置无效');
  }

  const workDirectory = await mkdtemp(join(options.tempRoot ?? tmpdir(), 'teacher-heic-'));
  const inputPath = join(workDirectory, 'source.heic');
  const outputPath = join(workDirectory, 'decoded.png');
  let operationError: unknown;
  try {
    await writeFile(inputPath, content, { mode: 0o600, flag: 'wx' });
    const probe = options.probeCommand ?? { command: nativeCommand('heic-probe') };
    const probeArgs = probe.args ? probe.args(inputPath, outputPath) : [inputPath];
    const probeStdout = await runNativeCommand(probe.command, probeArgs, {
      timeoutMs,
      stdoutLimit: 8_192,
    });
    const metadata = parseProbe(probeStdout);
    const pixelCount = metadata.width * metadata.height;
    if (!Number.isSafeInteger(pixelCount) || pixelCount > options.maxPixels) {
      throw fail('pixel_limit_exceeded', `图片像素数超过当前安全处理上限 ${options.maxPixels}；原件未修改`);
    }

    const decoder = options.decoderCommand ?? { command: nativeCommand('heif-dec') };
    const decoderArgs = decoder.args
      ? decoder.args(inputPath, outputPath)
      : ['--strict', '--quiet', '--output', outputPath, inputPath];
    await runNativeCommand(decoder.command, decoderArgs, {
      timeoutMs,
      stdoutLimit: 8_192,
      watchedFile: outputPath,
      watchedFileLimit: maxDecodedPngBytes,
    });
    const outputInfo = await stat(outputPath).catch((error: unknown) => {
      throw fail('tile_processing_failed', 'HEIC解码工具未生成有效PNG；原件未修改', error);
    });
    if (!outputInfo.isFile() || outputInfo.size < 1) {
      throw fail('tile_processing_failed', 'HEIC解码工具未生成有效PNG；原件未修改');
    }
    if (outputInfo.size > maxDecodedPngBytes) {
      throw fail('pixel_limit_exceeded', 'HEIC解码后的PNG超过当前安全处理上限；未缩小图片，原件未修改');
    }
    const decodedPng = await readFile(outputPath);
    return {
      content: decodedPng,
      width: metadata.width,
      height: metadata.height,
      bitDepth: metadata.bitDepth < 1 ? null : metadata.bitDepth,
      hasAlpha: metadata.alpha,
      hasDepthImage: metadata.depthImage,
      auxiliaryImageCount: metadata.auxiliaryImages,
    };
  } catch (error) {
    operationError = error;
    if (error instanceof HeicDecodeError) throw error;
    throw fail('tile_processing_failed', 'HEIC图片预处理失败；原件未修改', error);
  } finally {
    try {
      await rm(workDirectory, { recursive: true, force: true });
    } catch (error) {
      throw fail('tile_processing_failed', 'HEIC临时文件清理失败；请稍后重试',
        operationError === undefined ? error : new AggregateError([operationError, error]));
    }
  }
}
