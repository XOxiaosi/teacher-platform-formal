import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createMediaAssetService, createMediaFileCipher } from '../../../src/features/media/index.js';
import { createMediaOrphanReaper } from '../../../src/features/media/media-orphan-reaper.js';
import { createMediaAssetRetention } from '../../../src/features/media/media-asset-retention.js';
import { MATERIAL_CHUNK_BYTES, materialMime } from '../../../src/features/media/material-file-operations.js';
import { createCaptureService } from '../../../src/features/capture/index.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createFieldCipher, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createStorage } from '../../../src/shared/storage/index.js';
import { createMaterialsRouter } from '../../../src/app/routes/materials.routes.js';
import type { AuthService } from '../../../src/features/auth/index.js';

const prisma = new PrismaClient();
const teacherId = `formal-material-${randomUUID()}`;
const retentionTeacherIds: string[] = [];
function newRetentionTeacher() { const value = `media-retention-${randomUUID()}`; retentionTeacherIds.push(value); return value; }
const cipher = createFieldCipher(loadEncryptionKey().key);
const files = new Map<string, Buffer>();
let largestWrite = 0;
const storage = createStorage({ rootDir: '.', backend: {
  async put(key, value) { const bytes = Buffer.from(value); largestWrite = Math.max(largestWrite, bytes.length); files.set(key, bytes); },
  async get(key) { const bytes = files.get(key); if (!bytes) throw new Error('missing'); return bytes; },
  async delete(key) { files.delete(key); }, async list(prefix) { return [...files.keys()].filter(key => key.startsWith(prefix)); },
} });
const media = createMediaAssetService({ getClient: async () => prisma, storage, mediaCipher: createMediaFileCipher(Buffer.alloc(32, 42)) });
const capture = createCaptureService({ prisma, cipher, deleteMaterialOriginals: media.deleteRedactedOriginals });
const tasks = createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'available' });
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
async function* chunks(content: Buffer) { for (let offset = 0; offset < content.length; offset += 65537) yield content.subarray(offset, offset + 65537); }
async function upload(content = png, clientRequestId = randomUUID(), type: 'image' | 'audio' = 'image', owner = teacherId) {
  const result = await media.uploadStream({ teacherId: owner, clientRequestId, mediaType: type, content: chunks(content) });
  expect(result.ok, JSON.stringify(result)).toBe(true); if (!result.ok) throw new Error('upload failed'); return result.value;
}
beforeEach(() => { largestWrite = 0; });
afterAll(async () => {
  const testTeacherIds = [teacherId, ...retentionTeacherIds];
  await prisma.changeLog.deleteMany({ where: { teacherId: { in: testTeacherIds } } });
  await prisma.studentRecord.deleteMany({ where: { teacherId: { in: testTeacherIds } } });
  await prisma.studentSourceRecord.deleteMany({ where: { teacherId: { in: testTeacherIds } } });
  await prisma.student.deleteMany({ where: { teacherId: { in: testTeacherIds } } });
  await prisma.captureCandidate.deleteMany({ where: { teacherId: { in: testTeacherIds } } });
  await prisma.captureTask.deleteMany({ where: { teacherId: { in: testTeacherIds } } });
  await prisma.captureDeletionReceipt.deleteMany({ where: { teacherId: { in: testTeacherIds } } });
  await prisma.captureEvent.deleteMany({ where: { teacherId: { in: testTeacherIds } } });
  await prisma.conversationTurn.deleteMany({ where: { teacherId: { in: testTeacherIds } } });
  await prisma.agentExecution.deleteMany({ where: { teacherId: { in: testTeacherIds } } });
  await prisma.taskRuntime.deleteMany({ where: { teacherId: { in: testTeacherIds } } });
  await prisma.conversation.deleteMany({ where: { teacherId: { in: testTeacherIds } } });
  await prisma.mediaAsset.deleteMany({ where: { teacherId: { in: testTeacherIds } } });
  await prisma.$disconnect();
});

describe('formal material originals and manual review', () => {
  it('streams an image beyond the legacy limit through bounded encrypted chunks and reads all bytes', async () => {
    const content = Buffer.concat([png, Buffer.alloc(11 * 1024 * 1024, 61)]);
    const asset = await upload(content);
    const row = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } });
    expect(row.chunkPaths).toHaveLength(3);
    expect(largestWrite).toBeLessThanOrEqual(MATERIAL_CHUNK_BYTES + 37);
    expect(files.get(row.chunkPaths[0])!.subarray(0, 8).toString()).toBe('TPMEDENC');
    const result = await media.readStream(teacherId, asset.id); expect(result.ok).toBe(true); if (!result.ok) return;
    const read: Buffer[] = []; for await (const part of result.value.content) read.push(part);
    expect(Buffer.concat(read).equals(content)).toBe(true);
    expect(await media.readStream('another-teacher', asset.id)).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
  });
  it('deduplicates concurrent retries by request id while rejecting changed bytes', async () => {
    const clientRequestId = randomUUID();
    const pair = await Promise.all([upload(png, clientRequestId), upload(png, clientRequestId)]);
    expect(pair[0].id).toBe(pair[1].id);
    expect(await prisma.mediaAsset.count({ where: { teacherId, clientRequestId } })).toBe(1);
    const changed = await media.uploadStream({ teacherId, clientRequestId, mediaType: 'image', content: chunks(Buffer.concat([png, Buffer.from('changed')])) });
    expect(changed).toMatchObject({ ok: false, error: { code: 'VERSION_CONFLICT' } });
  });
  it('cleans encrypted chunks if source verification fails at its end', async () => {
    const before = new Set(files.keys()); const clientRequestId = randomUUID();
    async function* failed() { yield Buffer.concat([png, Buffer.alloc(MATERIAL_CHUNK_BYTES)]); throw new Error('bad final padding'); }
    expect(await media.uploadStream({ teacherId, clientRequestId, mediaType: 'image', content: failed() })).toMatchObject({ ok: false, error: { code: 'INTERNAL_ERROR' } });
    expect(new Set(files.keys())).toEqual(before);
    expect(await prisma.mediaAsset.count({ where: { teacherId, clientRequestId } })).toBe(0);
  });
  it('accepts supported original formats and rejects mismatched content', async () => {
    const heic = Buffer.from([0, 0, 0, 24, ...Buffer.from('ftypheic'), 0, 0, 0, 0, ...Buffer.from('heicmif1')]);
    expect((await upload(heic)).mimeType).toBe('image/heic');
    expect((await upload(Buffer.from('RIFFxxxxWAVEbody'), randomUUID(), 'audio')).mimeType).toBe('audio/wav');
    expect(materialMime(Buffer.from('GIF89a'), 'image')).toBeNull();
    expect(await media.uploadStream({ teacherId, clientRequestId: randomUUID(), mediaType: 'image', content: chunks(Buffer.from('ID3audiobody')) })).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
  });
  it('preserves sources, rejects foreign and mixed media, and confirms only manual reviewed text', async () => {
    const image = await upload(); const audio = await upload(Buffer.from('ID3audio'), randomUUID(), 'audio');
    expect(await capture.createMaterial({ teacherId, clientRequestId: randomUUID(), assetIds: [image.id, audio.id], text: '' })).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
    expect(await capture.createMaterial({ teacherId: 'another-teacher', clientRequestId: randomUUID(), assetIds: [image.id], text: '' })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    const input = { teacherId, clientRequestId: randomUUID(), assetIds: [image.id], text: '' };
    const created = await capture.createMaterial(input); expect(created.ok).toBe(true); if (!created.ok) return;
    expect(created.value.capture).toMatchObject({ mediaAssetIds: [image.id], sourceType: 'image', task: { status: 'waiting_input' }, candidate: { payload: { text: '' }, confidence: null } });
    expect(await capture.createMaterial(input)).toMatchObject({ ok: true, value: { replayed: true } });
    const eventId = created.value.capture.id; const candidateId = created.value.capture.candidate.id;
    const student = await prisma.student.create({ data: { teacherId, name: '化名材料学生', grade: '初一', currentStatus: 'active', createdAtTs: new Date(), updatedAtTs: new Date() } });
    expect(await capture.confirmRecord({ teacherId, eventId, candidateId, version: 1, studentId: student.id, clientRequestId: randomUUID() })).toMatchObject({ ok: false });
    expect(await capture.editCandidate({ teacherId, eventId, candidateId, version: 1, text: '教师核对：已订正两道题' })).toMatchObject({ ok: true });
    const confirmation = { teacherId, eventId, candidateId, version: 2, studentId: student.id, clientRequestId: randomUUID() };
    expect(await capture.confirmRecord(confirmation)).toMatchObject({ ok: true, value: { replayed: false } });
    expect(await capture.confirmRecord(confirmation)).toMatchObject({ ok: true, value: { replayed: true } });
    expect(await prisma.studentRecord.count({ where: { teacherId, studentId: student.id } })).toBe(1);
    expect((await prisma.captureEvent.findUniqueOrThrow({ where: { id: eventId } })).mediaAssetIds).toEqual([image.id]);
  });
  it('records original ids in the shared conversation without a queued model execution', async () => {
    const asset = await upload(); const conversation = await tasks.getOrCreateCurrentConversation({ teacherId }); if (!conversation.ok) throw new Error('conversation');
    const input = { teacherId, conversationId: conversation.value.id, clientRequestId: randomUUID(), message: '提交图片', reply: '原件已保存，尚未识别内容。', assetIds: [asset.id] };
    const result = await tasks.recordMaterialMessage(input); expect(result).toMatchObject({ ok: true, value: { task: { status: 'waiting_input', canResume: false } } });
    if (!result.ok) return;
    expect((await prisma.conversationTurn.findUniqueOrThrow({ where: { id: result.value.receipt.userTurnId } })).mediaAssetIds).toEqual([asset.id]);
    expect(await tasks.recordMaterialMessage(input)).toMatchObject({ ok: true, value: { replayed: true } });
    expect(await prisma.taskRuntime.count({ where: { id: result.value.task.id, status: 'queued' } })).toBe(0);
  });
  it('requires an authenticated cookie and never accepts a spoofed teacher header', async () => {
    const auth = { validateToken: async (token: string) => token === 'valid' ? { ok: true, value: { teacherId } } : { ok: false, error: { code: 'PERMISSION_DENIED', message: 'expired' } } } as AuthService;
    const app = express(); app.use(express.json()); app.use(createMaterialsRouter(media, capture, auth, tasks));
    await request(app).post('/materials').set('x-teacher-id', teacherId).set('x-material-type', 'image').set('Content-Type', 'application/octet-stream').send(png).expect(401);
    await request(app).post('/materials').set('Cookie', 'sessionToken=invalid').set('x-teacher-id', teacherId).set('x-material-type', 'image').set('Content-Type', 'application/octet-stream').send(png).expect(401);
    const response = await request(app).post('/materials').set('Cookie', 'sessionToken=valid').set('x-teacher-id', 'spoofed').set('x-material-type', 'image').set('x-client-request-id', randomUUID()).set('Content-Type', 'application/octet-stream').send(png).expect(201);
    expect(await prisma.mediaAsset.findUniqueOrThrow({ where: { id: response.body.data.id } })).toMatchObject({ teacherId });
    const downloaded = await request(app).get(`/materials/${response.body.data.id}/file`).set('Cookie', 'sessionToken=valid').expect(200);
    expect(downloaded.body).toEqual(png);
  });
  it('protects media referenced by a capture or conversation from orphan cleanup', async () => {
    const asset = await upload();
    const input = { teacherId, clientRequestId: randomUUID(), assetIds: [asset.id], text: '原件说明' };
    expect(await capture.createMaterial(input)).toMatchObject({ ok: true });
    const reaper = createMediaOrphanReaper({ getClient: async () => prisma, storage, retentionMs: 0 });
    await reaper.markOrphans();
    expect((await prisma.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } })).orphanStatus).toBe('active');
  });
  it('revokes original reads before a failed deletion and retries cleanup without resurrecting the request', async () => {
    const id = randomUUID(); const asset = await upload(png, id);
    const before = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } });
    const created = await capture.createMaterial({ teacherId, clientRequestId: randomUUID(), assetIds: [asset.id], text: '待删除原件' });
    if (!created.ok) throw new Error('capture');
    const broken = createCaptureService({ prisma, cipher, deleteMaterialOriginals: async () => ({ ok: false, error: { code: 'INTERNAL_ERROR', message: 'isolated injected failure' } }) });
    const deletion = await broken.requestDeletion({ teacherId, eventId: created.value.capture.id, clientRequestId: randomUUID() });
    expect(deletion).toMatchObject({ ok: true, value: { receipt: { status: 'failed', retryable: true } } });
    if (!deletion.ok) return;
    expect(await media.readStream(teacherId, asset.id)).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(await media.readFile(teacherId, asset.id)).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(await media.uploadStream({ teacherId, clientRequestId: id, mediaType: 'image', content: chunks(png) })).toMatchObject({ ok: false, error: { code: 'VERSION_CONFLICT' } });
    expect(await capture.retryDeletion({ teacherId, receiptId: deletion.value.receipt.id })).toMatchObject({ ok: true, value: { receipt: { status: 'completed' } } });
    expect(before.chunkPaths.every(path => !files.has(path))).toBe(true);
    expect(await prisma.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } })).toMatchObject({ orphanStatus: 'redacted', chunkPaths: [], originalPath: '' });
  });
  it('revokes an already obtained stream before its first or next chunk and projects shared deletion', async () => {
    const asset = await upload(Buffer.concat([png, Buffer.alloc(MATERIAL_CHUNK_BYTES + 1)]));
    const a = await capture.createMaterial({ teacherId, clientRequestId: randomUUID(), assetIds: [asset.id], text: 'A' }); if (!a.ok) throw new Error('capture A');
    const inputB = { teacherId, clientRequestId: randomUUID(), assetIds: [asset.id], text: 'B' };
    const b = await capture.createMaterial(inputB); if (!b.ok) throw new Error('capture B');
    const unopened = await media.readStream(teacherId, asset.id); const opened = await media.readStream(teacherId, asset.id);
    if (!unopened.ok || !opened.ok) throw new Error('stream');
    const iterator = opened.value.content[Symbol.asyncIterator](); expect((await iterator.next()).value).toHaveLength(MATERIAL_CHUNK_BYTES);
    const broken = createCaptureService({ prisma, cipher, deleteMaterialOriginals: async () => ({ ok: false, error: { code: 'INTERNAL_ERROR', message: 'disk unavailable' } }) });
    await broken.requestDeletion({ teacherId, eventId: a.value.capture.id, clientRequestId: randomUUID() });
    await expect(iterator.next()).rejects.toThrow('材料已删除');
    await expect(unopened.value.content[Symbol.asyncIterator]().next()).rejects.toThrow('材料已删除');
    expect(await capture.get({ teacherId, eventId: b.value.capture.id })).toMatchObject({ ok: true, value: { materialStatus: 'unavailable' } });
    expect(await capture.createMaterial(inputB)).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
  });
  it('commits a tombstone before removing files and rejects a capture while storage is still pending', async () => {
    const asset = await upload(); await prisma.mediaAsset.update({ where: { id: asset.id }, data: { orphanStatus: 'orphan', orphanMarkedAtTs: new Date(0) } });
    let entered!: () => void; const started = new Promise<void>(done => { entered = done; });
    let release!: () => void; const proceed = new Promise<void>(done => { release = done; });
    const gated = { ...storage, async delete(input: { fileRef: string }) { if (input.fileRef.includes(asset.id)) { entered(); await proceed; } return storage.delete(input); } };
    const reaper = createMediaOrphanReaper({ getClient: async () => prisma, storage: gated, retentionMs: 0 });
    const cleanup = reaper.cleanupExpired(); await started;
    try {
      expect((await prisma.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } })).orphanStatus).toBe('redacted');
      expect(await capture.createMaterial({ teacherId, clientRequestId: randomUUID(), assetIds: [asset.id], text: '晚到的材料组' })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    } finally { release(); }
    await cleanup;
  });
  it('never restores a redacted tombstone based on an earlier orphan snapshot', async () => {
    const asset = await upload(); await capture.createMaterial({ teacherId, clientRequestId: randomUUID(), assetIds: [asset.id], text: '已有引用' });
    await prisma.mediaAsset.update({ where: { id: asset.id }, data: { orphanStatus: 'orphan', orphanMarkedAtTs: new Date(0) } });
    let entered!: () => void; const started = new Promise<void>(done => { entered = done; });
    let release!: () => void; const proceed = new Promise<void>(done => { release = done; }); let gated = false;
    const proxy = new Proxy(prisma, { get(target, property) {
      if (property === 'mediaAsset') return new Proxy(target.mediaAsset, { get(delegate, name) {
        if (name === 'findMany') return async (...args: Parameters<typeof delegate.findMany>) => {
          const rows = await delegate.findMany(...args);
          if (!gated && rows.some(row => row.id === asset.id)) { gated = true; entered(); await proceed; }
          return rows;
        };
        const value = Reflect.get(delegate, name); return typeof value === 'function' ? value.bind(delegate) : value;
      } });
      const value = Reflect.get(target, property); return typeof value === 'function' ? value.bind(target) : value;
    } });
    const marking = createMediaOrphanReaper({ getClient: async () => proxy, storage }).markOrphans(); await started;
    await prisma.mediaAsset.update({ where: { id: asset.id }, data: { orphanStatus: 'redacted' } }); release(); await marking;
    expect((await prisma.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } })).orphanStatus).toBe('redacted');
  });
  it.each(['result', 'throw'])('keeps a partial cleanup unreadable after a %s failure until remaining chunks are removed', async failure => {
    const asset = await upload(Buffer.concat([png, Buffer.alloc(MATERIAL_CHUNK_BYTES + 1)]));
    const row = await prisma.mediaAsset.update({ where: { id: asset.id }, data: { orphanStatus: 'orphan', orphanMarkedAtTs: new Date(0) } });
    const broken = { ...storage, async delete(input: { fileRef: string }) {
      if (input.fileRef === row.chunkPaths[1]) {
        if (failure === 'throw') throw new Error('synthetic storage exception');
        return { ok: false as const, error: { code: 'INTERNAL_ERROR' as const, message: 'synthetic delete failure' } };
      }
      return storage.delete(input);
    } };
    await createMediaOrphanReaper({ getClient: async () => prisma, storage: broken, retentionMs: 0 }).cleanupExpired();
    expect(files.has(row.chunkPaths[0])).toBe(false); expect(files.has(row.chunkPaths[1])).toBe(true);
    expect((await prisma.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } })).orphanStatus).toBe('redacted');
    expect(await capture.createMaterial({ teacherId, clientRequestId: randomUUID(), assetIds: [asset.id], text: '不能引用残缺原件' })).toMatchObject({ ok: false });
    expect(await media.readStream(teacherId, asset.id)).toMatchObject({ ok: false });
    await createMediaOrphanReaper({ getClient: async () => prisma, storage, retentionMs: 0 }).cleanupExpired();
    expect(files.has(row.chunkPaths[1])).toBe(false);
    expect(await prisma.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } })).toMatchObject({ orphanStatus: 'redacted', originalPath: '', chunkPaths: [] });
  });
  it('applies 24h, 7d and 30d retention by processing outcome on both sides of the cutoff', async () => {
    const owner = newRetentionTeacher();
    const temporary = await upload(png, randomUUID(), 'image', owner);
    const recentTemporary = await upload(png, randomUUID(), 'image', owner);
    const failed = await upload(Buffer.from('ID3failed-audio'), randomUUID(), 'audio', owner);
    const successful = await upload(png, randomUUID(), 'image', owner);
    const now = (await prisma.$queryRaw<{ now: Date }[]>`SELECT statement_timestamp() AS "now"`)[0].now;
    await prisma.mediaAsset.updateMany({ where: { id: { in: [temporary.id, recentTemporary.id] } }, data: { ocrStatus: 'pending' } });
    await prisma.mediaAsset.update({ where: { id: failed.id }, data: { transcriptionStatus: 'failed' } });
    await prisma.mediaAsset.update({ where: { id: successful.id }, data: { ocrStatus: 'completed', ocrText: '保留识别结果' } });
    await prisma.mediaAsset.updateMany({ where: { id: { in: [temporary.id] } }, data: { createdAtTs: new Date(now.getTime() - 24 * 60 * 60 * 1000 - 10_000) } });
    await prisma.mediaAsset.update({ where: { id: recentTemporary.id }, data: { createdAtTs: new Date(now.getTime() - 24 * 60 * 60 * 1000 + 10_000) } });
    await prisma.mediaAsset.update({ where: { id: failed.id }, data: { createdAtTs: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000 - 10_000) } });
    await prisma.mediaAsset.update({ where: { id: successful.id }, data: { createdAtTs: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000 - 10_000) } });

    const result = await createMediaAssetRetention({ storage }).runOnce(prisma);
    expect(result).toMatchObject({ ok: true, value: { tombstoned: 3, deleted: 3, errors: 0 } });
    expect((await prisma.mediaAsset.findUniqueOrThrow({ where: { id: temporary.id } })).originalRetentionStatus).toBe('deleted');
    expect((await prisma.mediaAsset.findUniqueOrThrow({ where: { id: recentTemporary.id } })).originalRetentionStatus).toBe('available');
    expect((await prisma.mediaAsset.findUniqueOrThrow({ where: { id: failed.id } })).originalRetentionStatus).toBe('deleted');
    expect(await prisma.mediaAsset.findUniqueOrThrow({ where: { id: successful.id } })).toMatchObject({
      originalRetentionStatus: 'deleted', orphanStatus: 'active', ocrText: '保留识别结果', originalPath: '', chunkPaths: [],
    });
    await prisma.mediaAsset.update({ where: { id: recentTemporary.id }, data: { createdAtTs: new Date() } });
  });
  it('retains a confirmed formal record and recognition results after deleting only the original', async () => {
    const owner = newRetentionTeacher();
    const asset = await upload(png, randomUUID(), 'image', owner);
    const captureInput = { teacherId: owner, clientRequestId: randomUUID(), assetIds: [asset.id], text: '教师核对材料后补充的课堂记录' };
    const created = await capture.createMaterial(captureInput); if (!created.ok) throw new Error('capture');
    const student = await prisma.student.create({ data: { teacherId: owner, name: '保留正式记录学生', grade: '初一', currentStatus: 'active', createdAtTs: new Date(), updatedAtTs: new Date() } });
    const candidate = await capture.editCandidate({ teacherId: owner, eventId: created.value.capture.id, candidateId: created.value.capture.candidate.id, version: 1, text: '教师复核后的正式记录' });
    if (!candidate.ok) throw new Error('candidate');
    expect(await capture.confirmRecord({ teacherId: owner, eventId: created.value.capture.id, candidateId: candidate.value.candidate.id, version: 2, studentId: student.id, clientRequestId: randomUUID() })).toMatchObject({ ok: true });
    const now = (await prisma.$queryRaw<{ now: Date }[]>`SELECT statement_timestamp() AS "now"`)[0].now;
    await prisma.mediaAsset.update({ where: { id: asset.id }, data: {
      ocrStatus: 'completed', ocrText: '原始识别结果仍保留', ocrLayoutBlocks: [{ text: '版面结构仍保留' }],
      createdAtTs: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000 - 10_000),
    } });

    const swept = await createMediaAssetRetention({ storage }).runOnce(prisma);
    expect(swept).toMatchObject({ ok: true, value: { deleted: 1, errors: 0 } });
    expect(await prisma.studentRecord.count({ where: { teacherId: owner, studentId: student.id, redactedAtTs: null } })).toBe(1);
    expect(await prisma.captureEvent.count({ where: { id: created.value.capture.id, redactedAtTs: null } })).toBe(1);
    expect(await prisma.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } })).toMatchObject({
      originalRetentionStatus: 'deleted', originalDeletedAtTs: expect.any(Date), originalPath: '', chunkPaths: [],
      orphanStatus: 'active', ocrText: '原始识别结果仍保留', ocrLayoutBlocks: [{ text: '版面结构仍保留' }],
    });
    expect(await capture.get({ teacherId: owner, eventId: created.value.capture.id })).toMatchObject({ ok: true, value: { materialStatus: 'deleted' } });
    expect(await media.getOcr(owner, asset.id)).toMatchObject({ ok: true, value: { ocrText: '原始识别结果仍保留' } });
    expect(await media.readStream(owner, asset.id)).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(await media.readFile(owner, asset.id)).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(await capture.createMaterial({ teacherId: owner, clientRequestId: randomUUID(), assetIds: [asset.id], text: '不能引用已过期原件' }))
      .toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
  });
  it('commits unreadability before storage removal and retries failed physical deletion', async () => {
    const owner = newRetentionTeacher();
    const asset = await upload(png, randomUUID(), 'image', owner);
    const original = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } });
    const now = (await prisma.$queryRaw<{ now: Date }[]>`SELECT statement_timestamp() AS "now"`)[0].now;
    await prisma.mediaAsset.update({ where: { id: asset.id }, data: { createdAtTs: new Date(now.getTime() - 24 * 60 * 60 * 1000 - 10_000) } });
    const broken = { ...storage, async delete() { return { ok: false as const, error: { code: 'INTERNAL_ERROR' as const, message: 'synthetic storage failure' } }; } };
    const first = await createMediaAssetRetention({ storage: broken }).runOnce(prisma);
    expect(first).toMatchObject({ ok: true, value: { tombstoned: 1, deleted: 0, errors: 1 } });
    expect(await prisma.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } })).toMatchObject({ originalRetentionStatus: 'deleting', originalPath: original.originalPath });
    expect(await media.readStream(owner, asset.id)).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });

    const retry = await createMediaAssetRetention({ storage }).runOnce(prisma);
    expect(retry).toMatchObject({ ok: true, value: { tombstoned: 0, deleted: 1, errors: 0 } });
    expect(await prisma.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } })).toMatchObject({ originalRetentionStatus: 'deleted', originalPath: '', chunkPaths: [] });
  });
  it('cleans a chunk that finishes writing after its expired staging row was swept', async () => {
    const owner = newRetentionTeacher();
    let entered!: () => void; const started = new Promise<void>(resolve => { entered = resolve; });
    let release!: () => void; const proceed = new Promise<void>(resolve => { release = resolve; });
    const gated = { ...storage, async save(input: Parameters<typeof storage.save>[0]) { entered(); await proceed; return storage.save(input); } };
    const lateUploader = createMediaAssetService({ getClient: async () => prisma, storage: gated, mediaCipher: createMediaFileCipher(Buffer.alloc(32, 42)) });
    const pending = lateUploader.uploadStream({ teacherId: owner, clientRequestId: randomUUID(), mediaType: 'image', content: chunks(png) });
    await started;
    const stage = await prisma.mediaAsset.findFirstOrThrow({ where: { teacherId: owner, originalRetentionStatus: 'staging', clientRequestId: null }, orderBy: { createdAtTs: 'desc' } });
    const now = (await prisma.$queryRaw<{ now: Date }[]>`SELECT statement_timestamp() AS "now"`)[0].now;
    await prisma.mediaAsset.update({ where: { id: stage.id }, data: { createdAtTs: new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000) } });
    const swept = await createMediaAssetRetention({ storage }).runOnce(prisma);
    expect(swept).toMatchObject({ ok: true, value: { deleted: 1, errors: 0 } });
    expect((await prisma.mediaAsset.findUniqueOrThrow({ where: { id: stage.id } })).originalRetentionStatus).toBe('deleted');
    release();
    expect(await pending).toMatchObject({ ok: false, error: { code: 'INTERNAL_ERROR' } });
    expect([...files.keys()].some(key => key.startsWith(`media/${owner}/${stage.id}/`))).toBe(false);
    expect(await prisma.mediaAsset.findUniqueOrThrow({ where: { id: stage.id } })).toMatchObject({ originalRetentionStatus: 'deleted', originalPath: '', chunkPaths: [] });
  });
  it('cleans restore-privacy tombstones by exact prefix and keeps them deleting until storage is empty', async () => {
    const owner = newRetentionTeacher();
    const asset = await upload(png, randomUUID(), 'image', owner);
    const original = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } });
    expect(files.has(original.chunkPaths[0])).toBe(true);
    await prisma.mediaAsset.update({ where: { id: asset.id }, data: {
      orphanStatus: 'redacted', originalRetentionStatus: 'deleting', originalDeletedAtTs: null,
      originalPath: '', chunkPaths: [],
    } });
    const broken = { ...storage, async delete() { return { ok: false as const, error: { code: 'INTERNAL_ERROR' as const, message: 'synthetic restore cleanup failure' } }; } };
    expect(await createMediaAssetRetention({ storage: broken }).runOnce(prisma)).toMatchObject({ ok: true, value: { errors: 1 } });
    expect(files.has(original.chunkPaths[0])).toBe(true);
    expect(await prisma.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } })).toMatchObject({
      orphanStatus: 'redacted', originalRetentionStatus: 'deleting', originalDeletedAtTs: null, originalPath: '', chunkPaths: [],
    });

    expect(await createMediaAssetRetention({ storage }).runOnce(prisma)).toMatchObject({ ok: true, value: { deleted: 1, errors: 0 } });
    expect(files.has(original.chunkPaths[0])).toBe(false);
    expect(await prisma.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } })).toMatchObject({
      orphanStatus: 'redacted', originalRetentionStatus: 'deleted', originalDeletedAtTs: expect.any(Date), originalPath: '', chunkPaths: [],
    });
  });
  it('reconciles interrupted formal deletion by exact prefix and completes the independent original tombstone', async () => {
    const owner = newRetentionTeacher();
    const asset = await upload(png, randomUUID(), 'image', owner);
    const original = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } });
    const unregistered = `media/${owner}/${asset.id}/late-chunk`;
    files.set(unregistered, Buffer.from('synthetic unregistered object'));
    await prisma.mediaAsset.update({ where: { id: asset.id }, data: {
      orphanStatus: 'redacted', originalRetentionStatus: 'available', originalDeletedAtTs: null,
      ocrStatus: 'completed', ocrText: '必须随正式记录删除', ocrConfidence: 0.9, ocrLayoutBlocks: [{ text: '派生版面' }],
    } });
    const broken = { ...storage, async delete(input: { fileRef: string }) {
      if (input.fileRef === unregistered) return { ok: false as const, error: { code: 'INTERNAL_ERROR' as const, message: 'synthetic partial deletion' } };
      return storage.delete(input);
    } };

    const interrupted = await createMediaOrphanReaper({ getClient: async () => prisma, storage: broken }).cleanupExpired();
    expect(interrupted).toMatchObject({ ok: true, value: { errors: 1 } });
    expect(await prisma.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } })).toMatchObject({
      orphanStatus: 'redacted', originalRetentionStatus: 'deleting', originalPath: original.originalPath,
    });
    expect(files.has(unregistered)).toBe(true);

    const retried = await createMediaAssetRetention({ storage }).runOnce(prisma);
    expect(retried).toMatchObject({ ok: true, value: { deleted: 1, errors: 0 } });
    expect([...files.keys()].some(key => key.startsWith(`media/${owner}/${asset.id}/`))).toBe(false);
    expect(await prisma.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } })).toMatchObject({
      orphanStatus: 'redacted', originalRetentionStatus: 'deleted', originalDeletedAtTs: expect.any(Date),
      originalPath: '', chunkPaths: [], ocrText: null, ocrConfidence: null, ocrLayoutBlocks: null,
    });
  });
  it('completes a redacted tombstone directly and removes unregistered objects under its exact prefix', async () => {
    const owner = newRetentionTeacher();
    const asset = await upload(png, randomUUID(), 'image', owner);
    const original = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } });
    const unregistered = `media/${owner}/${asset.id}/late-chunk`;
    files.set(unregistered, Buffer.from('synthetic unregistered object'));
    await prisma.mediaAsset.update({ where: { id: asset.id }, data: {
      orphanStatus: 'redacted', originalRetentionStatus: 'available', originalDeletedAtTs: null,
      ocrStatus: 'completed', ocrText: '必须随正式记录删除', ocrConfidence: 0.9, ocrLayoutBlocks: [{ text: '派生版面' }],
      transcriptionStatus: 'completed', transcriptionText: '语音派生文本', transcriptionConfidence: 0.8,
    } });

    const cleaned = await createMediaOrphanReaper({ getClient: async () => prisma, storage }).cleanupExpired();

    expect(cleaned).toMatchObject({ ok: true, value: { deleted: 1, errors: 0 } });
    expect([...files.keys()].some(key => key.startsWith(`media/${owner}/${asset.id}/`))).toBe(false);
    expect(files.has(original.chunkPaths[0])).toBe(false);
    expect(await prisma.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } })).toMatchObject({
      orphanStatus: 'redacted', originalRetentionStatus: 'deleted', originalDeletedAtTs: expect.any(Date),
      originalPath: '', chunkPaths: [], ocrText: null, ocrConfidence: null, ocrLayoutBlocks: null,
      transcriptionText: null, transcriptionConfidence: null,
    });
  });
  it('tracks the legacy upload before storage and reopens deletion state for a failed late-write cleanup', async () => {
    const owner = newRetentionTeacher();
    let entered!: () => void; const started = new Promise<void>(resolve => { entered = resolve; });
    let release!: () => void; const proceed = new Promise<void>(resolve => { release = resolve; });
    const gated = { ...storage, async save(input: Parameters<typeof storage.save>[0]) { entered(); await proceed; return storage.save(input); } };
    const legacyUploader = createMediaAssetService({ getClient: async () => prisma, storage: gated, mediaCipher: createMediaFileCipher(Buffer.alloc(32, 42)) });
    const pending = legacyUploader.upload({ teacherId: owner, mediaType: 'image', originalFilename: 'legacy.png', mimeType: 'image/png', content: png });
    await started;
    const stage = await prisma.mediaAsset.findFirstOrThrow({ where: { teacherId: owner, originalRetentionStatus: 'staging', clientRequestId: null } });
    expect(stage.originalPath).toBe(`media/${owner}/${stage.id}/original`);
    const now = (await prisma.$queryRaw<{ now: Date }[]>`SELECT statement_timestamp() AS "now"`)[0].now;
    await prisma.mediaAsset.update({ where: { id: stage.id }, data: { createdAtTs: new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000) } });
    expect(await createMediaAssetRetention({ storage }).runOnce(prisma)).toMatchObject({ ok: true, value: { deleted: 1, errors: 0 } });
    release();
    expect(await pending).toMatchObject({ ok: false, error: { code: 'INTERNAL_ERROR' } });
    expect([...files.keys()].some(key => key.startsWith(`media/${owner}/${stage.id}/`))).toBe(true);

    const broken = { ...storage, async delete() { return { ok: false as const, error: { code: 'INTERNAL_ERROR' as const, message: 'synthetic late-write cleanup failure' } }; } };
    expect(await createMediaAssetRetention({ storage: broken }).runOnce(prisma)).toMatchObject({ ok: true, value: { errors: 1 } });
    expect(await prisma.mediaAsset.findUniqueOrThrow({ where: { id: stage.id } })).toMatchObject({ originalRetentionStatus: 'deleting', originalDeletedAtTs: null });
    const retry = await createMediaAssetRetention({ storage }).runOnce(prisma);
    expect(retry).toMatchObject({ ok: true, value: { deleted: 1, errors: 0 } });
    expect([...files.keys()].some(key => key.startsWith(`media/${owner}/${stage.id}/`))).toBe(false);
    expect(await prisma.mediaAsset.findUniqueOrThrow({ where: { id: stage.id } })).toMatchObject({ originalRetentionStatus: 'deleted', originalPath: '', chunkPaths: [] });
  });
});
