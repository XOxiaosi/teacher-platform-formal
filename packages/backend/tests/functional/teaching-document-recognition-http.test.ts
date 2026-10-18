import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createHash } from 'node:crypto';
import PDFDocument from 'pdfkit';
import sharp from 'sharp';
import { PrismaClient } from '@prisma/client';
import { err, notFound, ok, validationError } from '@teacher-platform/contracts';
import type { AuthenticatedRequest } from '../../src/app/middleware/require-auth.js';
import { createTeachingDocumentRecognitionRouter } from '../../src/app/routes/teaching-document-recognition.routes.js';
import { createTeachingDocumentIoRouter } from '../../src/app/routes/teaching-document-io.routes.js';
import { createTeachingContentService } from '../../src/features/teaching-content/index.js';
import type { DocumentRecognitionMediaPort } from '../../src/features/teaching-documents/index.js';

// Executed only by the repository's fresh PostgreSQL harness; no developer .env is consulted.
const db = new PrismaClient();
const owner = 'test-document-ocr-owner'; const helper = 'test-document-ocr-helper'; const stranger = 'test-document-ocr-stranger';
const accounts = [owner, helper, stranger];
const service = createTeachingContentService({ getClient: async () => db });
let sequence = 0;
const nextId = (prefix = 'request') => `${prefix}-${++sequence}`;
function value<T>(result: { ok: true; value: T } | { ok: false; error: unknown }): T {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
}

async function blankPdf(pages = 2): Promise<Buffer> {
  const doc = new PDFDocument({ autoFirstPage: false });
  const chunks: Buffer[] = [];
  const completed = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', chunk => chunks.push(chunk)); doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject);
  });
  for (let page = 0; page < pages; page++) doc.addPage();
  doc.end(); return completed;
}

function controlledMedia() {
  let failUploadAt = 0;
  let uploadAttempts = 0;
  const uploadStream = vi.fn<DocumentRecognitionMediaPort['uploadStream']>(async input => {
    uploadAttempts++;
    if (failUploadAt === uploadAttempts) return err(validationError('合成上传失败'));
    const chunks: Buffer[] = [];
    for await (const part of input.content) chunks.push(Buffer.from(part));
    const buffer = Buffer.concat(chunks);
    expect((await sharp(buffer).metadata()).format).toBe('png');
    const hash = createHash('sha256').update(buffer).digest('hex');
    const previous = await db.mediaAsset.findUnique({ where: { teacherId_clientRequestId: { teacherId: input.teacherId, clientRequestId: input.clientRequestId } } });
    const row = previous ?? await db.mediaAsset.create({ data: {
      teacherId: input.teacherId, clientRequestId: input.clientRequestId, mediaType: 'image', mimeType: 'image/png',
      sizeBytes: buffer.length, sha256: hash, originalPath: `synthetic-page/${hash}`, originalRetentionStatus: 'available',
    } });
    expect(row.sha256).toBe(hash);
    return ok({ id: row.id });
  });
  const getOcr = vi.fn<DocumentRecognitionMediaPort['getOcr']>(async (teacherId, assetId) => {
    const row = await db.mediaAsset.findFirst({ where: { id: assetId, teacherId, orphanStatus: { not: 'redacted' } } });
    if (!row) return err(notFound('媒体资产不存在'));
    return ok({ assetId, ocrStatus: row.ocrStatus, ocrText: row.ocrText, ocrConfidence: null, ocrLayoutBlocks: null, job: null });
  });
  const submitOcr = vi.fn<DocumentRecognitionMediaPort['submitOcr']>(async (teacherId, assetId, channel) => {
    expect(channel).toBe('teaching_document');
    const updated = await db.mediaAsset.updateMany({ where: { id: assetId, teacherId, ocrStatus: { in: ['none', 'failed'] } }, data: { ocrStatus: 'pending' } });
    if (!updated.count) return err(validationError('合成作业不可提交'));
    return ok({ assetId, jobId: `synthetic-job-${assetId}`, ocrStatus: 'pending' });
  });
  const media = { uploadStream, getOcr, submitOcr } satisfies DocumentRecognitionMediaPort;
  return { media, uploadStream, getOcr, submitOcr, failUpload(number: number) { failUploadAt = number; } };
}

function appFor(media: DocumentRecognitionMediaPort) {
  const app = express();
  app.use(express.json());
  // Trusted-session test port. Production identity is supplied by the existing core guard, never x-teacher-id.
  app.use((req, _res, next) => { const id = req.header('x-test-session'); if (id && accounts.includes(id)) (req as AuthenticatedRequest).teacherId = id; next(); });
  app.use('/api', createTeachingDocumentIoRouter(service));
  app.use('/api', createTeachingDocumentRecognitionRouter(service, media));
  return app;
}

async function upload(app: ReturnType<typeof appFor>, buffer: Buffer, fileName = '合成扫描件.pdf') {
  const response = await request(app).post('/api/teaching-content/upload').set('x-test-session', owner)
    .set('x-client-request-id', nextId('upload')).set('x-file-name', encodeURIComponent(fileName))
    .set('Content-Type', 'application/octet-stream').send(buffer);
  expect(response.status).toBe(201); return response.body.data as { id: string; version: number; payload: Record<string, unknown> };
}
const route = (id: string) => `/api/teaching-content/documents/${id}/recognition`;
async function completeAll(id: string) {
  const manifest = value(await service.getRecognition({ teacherId: owner, id }))!;
  for (const page of manifest.pages as Array<{ assetId: string; pageNumber: number }>) await db.mediaAsset.update({ where: { id: page.assetId }, data: { ocrStatus: 'completed', ocrText: `合成第${page.pageNumber}页识别文字` } });
  return manifest;
}
async function assertOriginalUnchanged(app: ReturnType<typeof appFor>, id: string, buffer: Buffer) {
  expect(value(await service.getOriginal({ teacherId: owner, id })).base64).toBe(buffer.toString('base64'));
  const response = await request(app).get(`/api/teaching-content/documents/${id}/download?format=original`).set('x-test-session', owner);
  expect(response.status).toBe(200); expect(Buffer.from(response.body)).toEqual(buffer);
}

async function clean() {
  await db.teachingContentReceipt.deleteMany({ where: { teacherId: { in: accounts } } });
  await db.teachingContentDocument.deleteMany({ where: { teacherId: { in: accounts } } });
  await db.teachingContentGrant.deleteMany({ where: { ownerTeacherId: { in: accounts } } });
  await db.mediaAsset.deleteMany({ where: { teacherId: { in: accounts } } });
}
beforeAll(async () => {
  for (const id of accounts) await db.teacherRegistry.create({ data: { id, email: `${id}@example.invalid`, displayName: '识别合成教师', passwordHash: 'synthetic-no-login', databaseName: 'synthetic' } });
});
afterEach(clean);
afterAll(async () => { await clean(); await db.teacherRegistry.deleteMany({ where: { id: { in: accounts } } }); await db.$disconnect(); });

describe('authenticated document recognition HTTP against real encrypted content persistence', () => {
  it('raw original upload queues actual pages, pending reads never apply, and completion requires explicit versioned save', async () => {
    const port = controlledMedia(); const app = appFor(port.media); const original = await blankPdf();
    const document = await upload(app, original);
    expect(document.payload.parseStatus).toBe('needs_ocr');
    expect((await request(app).get(route(document.id)).set('x-test-session', owner)).body.data.status).toBe('not_started');
    const queued = await request(app).post(route(document.id)).set('x-test-session', owner).send({ pages: [{ assetId: 'client-forgery', pageNumber: 1 }] });
    expect(queued.status).toBe(202); expect(queued.body.data).toMatchObject({ status: 'queued', pageCount: 2 });
    expect(queued.body.data).not.toHaveProperty('pages'); expect(port.submitOcr).toHaveBeenCalledTimes(2);
    const manifest = value(await service.getRecognition({ teacherId: owner, id: document.id }))!;
    expect(manifest.expectedPageCount).toBe(2); expect(manifest.pages).toHaveLength(2);
    const saved = await db.teachingContentOriginal.findUniqueOrThrow({ where: { documentId: document.id } });
    expect(saved.contentCiphertext).toMatch(/^enc:v1:/); expect(saved.recognitionCiphertext).toMatch(/^enc:v1:/);
    const pending = await request(app).get(route(document.id)).set('x-test-session', owner);
    expect(pending.body.data).toMatchObject({ status: 'pending', canApply: false, expectedVersion: 1 });
    const blocked = await request(app).post(`${route(document.id)}/apply`).set('x-test-session', owner).send({ requestId: nextId(), expectedVersion: 1 });
    expect(blocked.status).toBe(400); expect(blocked.body.ok).toBe(false);
    const pages = manifest.pages as Array<{ assetId: string }>;
    await db.mediaAsset.update({ where: { id: pages[0].assetId }, data: { ocrStatus: 'completed', ocrText: '第一页已完成' } });
    const incomplete = await request(app).get(route(document.id)).set('x-test-session', owner);
    expect(incomplete.body.data).toMatchObject({ status: 'pending', canApply: false });
    expect(incomplete.body.data.text).toContain('第一页已完成');
    expect(value(await service.get({ teacherId: owner, id: document.id })).version).toBe(1);
    await completeAll(document.id);
    const completed = await request(app).get(route(document.id)).set('x-test-session', owner);
    expect(completed.body.data).toMatchObject({ status: 'parsed', canApply: true, expectedVersion: 1 });
    expect(value(await service.get({ teacherId: owner, id: document.id })).payload.extractedText).toBe('');
    const apply = await request(app).post(`${route(document.id)}/apply`).set('x-test-session', owner)
      .send({ requestId: nextId('apply'), expectedVersion: completed.body.data.expectedVersion, extractedText: '客户端伪造识别文字' });
    expect(apply.status).toBe(200); expect(apply.body.data.version).toBe(2);
    expect(apply.body.data.payload.extractedText).toContain('合成第1页识别文字');
    expect(apply.body.data.payload.markdown).toBe(apply.body.data.payload.extractedText);
    expect(apply.body.data.payload.extractedText).not.toContain('客户端伪造');
    expect(apply.body.data.payload.warnings.join('')).toContain('文字来自OCR');
    await assertOriginalUnchanged(app, document.id, original);
  });

  it('rejects header spoofing, another account and a read-only collaborator before any OCR or private manifest access', async () => {
    const port = controlledMedia(); const app = appFor(port.media); const document = await upload(app, await blankPdf(1));
    value(await service.update({ teacherId: owner, id: document.id, expectedVersion: 1, requestId: nextId(), visibility: 'shared', payload: document.payload as { title: string } }));
    value(await service.grant({ teacherId: owner, collaboratorEmail: `${helper}@example.invalid`, scopes: ['resources'], studentIds: [], requestId: nextId() }));
    expect(value(await service.get({ teacherId: helper, id: document.id })).id).toBe(document.id);
    const anonymous = await request(app).post(route(document.id)).set('x-teacher-id', owner);
    expect(anonymous.status).toBe(400);
    for (const caller of [stranger, helper]) {
      const post = await request(app).post(route(document.id)).set('x-test-session', caller).set('x-teacher-id', owner).send({ teacherId: owner });
      expect(post.status).toBe(caller === helper ? 403 : 404);
      expect((await request(app).get(route(document.id)).set('x-test-session', caller)).status).toBe(caller === helper ? 403 : 404);
      expect((await request(app).post(`${route(document.id)}/apply`).set('x-test-session', caller).send({ requestId: nextId(), expectedVersion: 2 })).status).toBe(caller === helper ? 403 : 404);
    }
    expect(port.uploadStream).not.toHaveBeenCalled(); expect(port.submitOcr).not.toHaveBeenCalled();
    expect(value(await service.getRecognition({ teacherId: owner, id: document.id }))).toBeNull();
  });

  it('missing uploaded pages cannot become parsed; retry adds the missing page without re-queuing completed work', async () => {
    const port = controlledMedia(); port.failUpload(2); const app = appFor(port.media); const original = await blankPdf();
    const document = await upload(app, original);
    const queued = await request(app).post(route(document.id)).set('x-test-session', owner);
    expect(queued.status).toBe(202); expect(queued.body.data.status).toBe('partial');
    const partial = await completeAll(document.id); expect(partial.pages).toHaveLength(1);
    const missing = await request(app).get(route(document.id)).set('x-test-session', owner);
    expect(missing.body.data).toMatchObject({ status: 'failed', canApply: false }); expect(missing.body.data.warnings.join('')).toContain('尚未完整登记');
    expect((await request(app).post(`${route(document.id)}/apply`).set('x-test-session', owner).send({ requestId: nextId(), expectedVersion: 1 })).status).toBe(400);
    expect((await request(app).post(route(document.id)).set('x-test-session', owner)).status).toBe(202);
    expect(port.submitOcr).toHaveBeenCalledTimes(2);
    expect(value(await service.getRecognition({ teacherId: owner, id: document.id }))!.pages).toHaveLength(2);
    expect((await request(app).get(route(document.id)).set('x-test-session', owner)).body.data.status).toBe('pending');
    await completeAll(document.id);
    expect((await request(app).post(`${route(document.id)}/apply`).set('x-test-session', owner).send({ requestId: nextId(), expectedVersion: 1 })).status).toBe(200);
    await assertOriginalUnchanged(app, document.id, original);
  });

  it('a manual edit between recognition preview and apply causes 409 and preserves text, history and original bytes', async () => {
    const port = controlledMedia(); const app = appFor(port.media); const original = await blankPdf(1); const document = await upload(app, original);
    await request(app).post(route(document.id)).set('x-test-session', owner); await completeAll(document.id);
    const preview = await request(app).get(route(document.id)).set('x-test-session', owner);
    const edited = value(await service.update({ teacherId: owner, id: document.id, requestId: nextId('manual'), expectedVersion: 1,
      payload: { ...document.payload, title: '教师手工核对资料', extractedText: '教师手工核对后的正文', markdown: '教师手工核对后的正文（页面展示源）' } }));
    expect(edited.version).toBe(2);
    const conflict = await request(app).post(`${route(document.id)}/apply`).set('x-test-session', owner).send({ requestId: nextId('stale'), expectedVersion: preview.body.data.expectedVersion });
    expect(conflict.status).toBe(409); expect(conflict.body.error.code).toBe('VERSION_CONFLICT');
    expect(value(await service.get({ teacherId: owner, id: document.id })).payload.extractedText).toBe('教师手工核对后的正文');
    const current = await request(app).get(route(document.id)).set('x-test-session', owner);
    const applyBody = { requestId: nextId('apply-current'), expectedVersion: current.body.data.expectedVersion };
    const applied = await request(app).post(`${route(document.id)}/apply`).set('x-test-session', owner).send(applyBody);
    expect(applied.status).toBe(200); expect(applied.body.data.version).toBe(3);
    expect(applied.body.data.payload.title).toBe('教师手工核对资料');
    expect(applied.body.data.payload.markdown).toBe(applied.body.data.payload.extractedText);
    expect(applied.body.data.payload.markdown).toContain('合成第1页识别文字');
    expect(value(await service.get({ teacherId: owner, id: document.id, version: 2 })).payload.extractedText).toBe('教师手工核对后的正文');
    expect(value(await service.get({ teacherId: owner, id: document.id, version: 2 })).payload.markdown).toBe('教师手工核对后的正文（页面展示源）');
    const replay = await request(app).post(`${route(document.id)}/apply`).set('x-test-session', owner).send(applyBody);
    expect(replay.status).toBe(200); expect(replay.body.data.version).toBe(3);
    expect(value(await service.versions({ teacherId: owner, id: document.id })).items).toHaveLength(3);
    await assertOriginalUnchanged(app, document.id, original);
  });

  it('an over-five-page source and a total queue failure remain clear failures with the original downloadable', async () => {
    const port = controlledMedia(); const app = appFor(port.media); const original = await blankPdf(6); const document = await upload(app, original);
    const oversized = await request(app).post(route(document.id)).set('x-test-session', owner);
    expect(oversized.status).toBe(400); expect(oversized.body.ok).toBe(false); expect(oversized.body.error.message).toContain('最多5页');
    expect(port.uploadStream).not.toHaveBeenCalled(); expect(port.submitOcr).not.toHaveBeenCalled();
    await assertOriginalUnchanged(app, document.id, original);
    port.failUpload(1);
    const image = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#ffffff' } }).png().toBuffer();
    const failed = await upload(app, image, '合成答题卡.png');
    const response = await request(app).post(route(failed.id)).set('x-test-session', owner);
    expect(response.status).toBe(400); expect(response.body.ok).toBe(false); expect(response.body.error.message).toContain('未能安全保存');
    await assertOriginalUnchanged(app, failed.id, image);
  });
});
