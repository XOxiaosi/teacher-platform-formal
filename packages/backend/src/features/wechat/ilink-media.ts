import { createDecipheriv, createHash } from 'node:crypto';
import { err, ok, validationError, type CommonError, type Result } from '@teacher-platform/contracts';
import type { NormalizedInboundMessage, WechatMediaItem } from './types.js';

const CDN_HOST = 'novac2c.cdn.weixin.qq.com';
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown) => typeof value === 'string' && value ? value : undefined;

/** Narrow host ports keep the WeChat protocol adapter independent of media/capture feature modules. */
export interface IlinkMediaAssetPort {
  uploadStream(input: {
    teacherId: string;
    clientRequestId: string;
    mediaType: 'image' | 'audio';
    content: AsyncIterable<Uint8Array>;
  }): Promise<Result<{ id: string }, CommonError>>;
}

export interface IlinkCapturePort {
  createMaterial(input: {
    teacherId: string;
    clientRequestId: string;
    assetIds: string[];
    text: string;
    sourceChannel: 'wechat';
  }): Promise<Result<unknown, CommonError>>;
}

/** Tencent/openclaw-weixin protocol: CDN references and AES-128-ECB/PKCS#7.
 * Only reference parsing and storage are implemented here; no OCR/ASR is implied. */
export function extractIlinkMedia(items: unknown): WechatMediaItem[] {
  if (!Array.isArray(items)) return [];
  return items.flatMap(item => {
    if (!object(item)) return [];
    const kind = item.type === 2 ? 'image' : item.type === 3 ? 'audio' : item.type === 4 ? 'file' : item.type === 5 ? 'video' : null;
    if (!kind) return [];
    const content = item[kind === 'audio' ? 'voice_item' : `${kind}_item`];
    if (!object(content)) return [{ kind, source: {} }];
    const media = object(content.media) ? content.media : {};
    return [{ kind, filename: text(content.file_name), source: { fullUrl: text(media.full_url), encryptedQuery: text(media.encrypt_query_param),
      aesKey: text(media.aes_key), imageHexKey: kind === 'image' ? text(content.aeskey) : undefined } }];
  });
}

export function trustedIlinkMediaUrl(source: WechatMediaItem['source']): URL | null {
  try {
    const url = source.fullUrl ? new URL(source.fullUrl) : source.encryptedQuery
      ? new URL(`https://${CDN_HOST}/c2c/download?encrypted_query_param=${encodeURIComponent(source.encryptedQuery)}`) : null;
    return url && url.protocol === 'https:' && url.hostname === CDN_HOST && !url.username && !url.password && !url.port && !url.hash ? url : null;
  } catch { return null; }
}

function mediaKey(item: WechatMediaItem): Buffer | null {
  if (item.source.imageHexKey) {
    if (!/^[a-f\d]{32}$/iu.test(item.source.imageHexKey)) throw new Error('invalid key');
    return Buffer.from(item.source.imageHexKey, 'hex');
  }
  if (!item.source.aesKey) {
    if (item.kind === 'image') return null;
    throw new Error('missing key');
  }
  const decoded = Buffer.from(item.source.aesKey, 'base64');
  if (decoded.length === 16) return decoded;
  if (decoded.length === 32 && /^[a-f\d]{32}$/iu.test(decoded.toString('ascii'))) return Buffer.from(decoded.toString('ascii'), 'hex');
  throw new Error('invalid key');
}

async function* decryptedBody(response: Response, key: Buffer | null): AsyncIterable<Uint8Array> {
  if (!response.body) throw new Error('missing body');
  const reader = response.body.getReader();
  const decipher = key ? createDecipheriv('aes-128-ecb', key, null) : null;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const content = decipher ? decipher.update(chunk.value) : chunk.value;
      if (content.length) yield content;
    }
    if (decipher) { const final = decipher.final(); if (final.length) yield final; }
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
}

export function createWechatMediaReceiver(options: { media: IlinkMediaAssetPort; capture?: IlinkCapturePort; fetchImpl?: typeof fetch }) {
  return { async receive(teacherId: string, message: NormalizedInboundMessage): Promise<Result<{ assetIds: string[]; message: string; reply: string }, CommonError>> {
    const items = message.media ?? [];
    if (!items.length) return err(validationError('没有可读取的微信材料'));
    const assetIds: string[] = []; const notes: string[] = []; const images: string[] = []; const audio: string[] = [];
    for (const [index, item] of items.entries()) {
      if (item.kind === 'video') { notes.push(`第 ${index + 1} 份视频不在当前支持范围，原件未保存。`); continue; }
      const url = trustedIlinkMediaUrl(item.source);
      if (!url) { notes.push(`第 ${index + 1} 份材料没有有效下载地址，原件未保存。`); continue; }
      try {
        const key = mediaKey(item);
        const response = await (options.fetchImpl ?? fetch)(url, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
        if (!response.ok) throw new Error('download failed');
        const fileAudio = item.kind === 'file' && /\.(?:m4a|mp3|wav)$/iu.test(item.filename ?? '');
        const clientRequestId = createHash('sha256').update(JSON.stringify([teacherId, message.channel, message.externalMessageId, index])).digest('hex');
        const uploaded = await options.media.uploadStream({ teacherId, clientRequestId, mediaType: item.kind === 'audio' || fileAudio ? 'audio' : 'image',
          content: decryptedBody(response, key) });
        if (!uploaded.ok) { notes.push(`第 ${index + 1} 份材料格式无法保存；支持 JPG、PNG、HEIC 图片及 M4A、MP3、WAV 音频，请在网页重新提交原件。`); continue; }
        assetIds.push(uploaded.value.id);
        (item.kind === 'audio' || fileAudio ? audio : images).push(uploaded.value.id);
        notes.push(`第 ${index + 1} 份原件已保存。`);
      } catch { notes.push(`第 ${index + 1} 份材料未能下载或解密，原件未保存，请重新发送或在网页提交。`); }
    }
    if (options.capture) {
      const groups = [...(images.length ? [images] : []), ...audio.map(id => [id])];
      for (const [index, group] of groups.entries()) {
        const clientRequestId = createHash('sha256').update(JSON.stringify(['wechat-capture', teacherId, message.externalMessageId, index])).digest('hex');
        const captured = await options.capture.createMaterial({ teacherId, clientRequestId, assetIds: group, text: message.text, sourceChannel: 'wechat' });
        notes.push(captured.ok ? '已放入待核对收件箱。' : '原件已保存，收件箱登记未完成；请先在助手查看材料，不要重复录入学生事实。');
      }
    }
    const reply = `${notes.join('\n')}\n尚未进行图片识别或语音转写，也没有写入学生记录。你可以在网页查看同一项材料任务，核对后补充文字继续。`;
    return ok({ assetIds, message: message.text, reply });
  } };
}
