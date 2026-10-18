import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { createTeachingContentService, registerTeachingContentTools } from '../../../src/features/teaching-content/index.js';
import { createToolRegistry } from '../../../src/shared/tool-registry/tool-registry.js';

const db = new PrismaClient();
const owner = 'test-content-owner'; const assistant = 'test-content-assistant'; const stranger = 'test-content-stranger';
const student = 'test-content-student'; const unshared = 'test-content-unshared';
const service = createTeachingContentService({ getClient: async () => db });
let sequence = 0;
const request = () => `request-${++sequence}`;
const resource = (title = '电学复习资料') => service.create({ teacherId: owner, requestId: request(), kind: 'resource', payload: { title, extractedText: '欧姆定律 I=U/R', tags: ['电学'], subject: '物理' } });
function value<T>(result: { ok: true; value: T } | { ok: false; error: unknown }): T {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
}
async function clean() {
  await db.teachingContentReceipt.deleteMany({ where: { teacherId: { in: [owner, assistant, stranger] } } });
  await db.teachingContentDocument.deleteMany({ where: { teacherId: { in: [owner, assistant, stranger] } } });
  await db.teachingContentGrant.deleteMany({ where: { ownerTeacherId: { in: [owner, assistant, stranger] } } });
  await db.mediaAsset.deleteMany({ where: { teacherId: { in: [owner, assistant, stranger] } } });
}
beforeAll(async () => {
  for (const id of [owner, assistant, stranger]) await db.teacherRegistry.create({ data: { id, email: `${id}@example.invalid`, displayName: id, passwordHash: 'synthetic-no-login', databaseName: 'synthetic' } });
  await db.student.createMany({ data: [{ id: student, teacherId: owner, name: '合成学生甲', grade: '初三' }, { id: unshared, teacherId: owner, name: '合成学生乙', grade: '初三' }] });
});
afterEach(clean);
afterAll(async () => {
  await clean(); await db.student.deleteMany({ where: { id: { in: [student, unshared] } } });
  await db.teacherRegistry.deleteMany({ where: { id: { in: [owner, assistant, stranger] } } }); await db.$disconnect();
});
describe('教学内容持久化与DSH插件', () => {
  it('加密保存原件与正文，list/get/context不暴露原件，幂等重放只创建一次', async () => {
    const input = { teacherId: owner, requestId: request(), kind: 'resource' as const, payload: { title: '带原件资料', extractedText: '真实提取正文', originalBase64: Buffer.from('synthetic-file').toString('base64'), fileName: '资料.txt', mimeType: 'text/plain' } };
    const created = value(await service.create(input)); const replay = value(await service.create(input));
    expect(replay.id).toBe(created.id); expect(await db.teachingContentDocument.count({ where: { teacherId: owner } })).toBe(1);
    const row = await db.teachingContentDocument.findUniqueOrThrow({ where: { id: created.id } });
    expect(row.payloadCiphertext).toMatch(/^enc:v1:/); expect(row.payloadCiphertext).not.toContain('真实提取正文');
    const original = await db.teachingContentOriginal.findUniqueOrThrow({ where: { documentId: created.id } });
    expect(original.contentCiphertext).toMatch(/^enc:v1:/);
    expect(created.payload).not.toHaveProperty('originalBase64');
    expect(value(await service.get({ teacherId: owner, id: created.id })).payload).not.toHaveProperty('originalBase64');
    expect(JSON.stringify(value(await service.context({ teacherId: owner })))).not.toContain('c3ludGhldGljLWZpbGU=');
    expect(value(await service.list({ teacherId: owner })).items[0].payload).not.toHaveProperty('extractedText');
    expect(value(await service.getOriginal({ teacherId: owner, id: created.id })).base64).toBe(input.payload.originalBase64);
    const conflict = await service.create({ ...input, payload: { ...input.payload, title: '不同请求' } });
    expect(conflict).toMatchObject({ ok: false, error: { code: 'VERSION_CONFLICT' } });
  });
  it('版本乐观锁阻止并发覆盖，历史正文完整回读，跨账号读写均拒绝', async () => {
    const created = value(await resource());
    const [a, b] = await Promise.all(['修订甲', '修订乙'].map(title => service.update({ teacherId: owner, id: created.id, expectedVersion: 1, requestId: request(), payload: { title, extractedText: title } })));
    expect([a, b].filter(r => r.ok)).toHaveLength(1);
    expect([a, b].find(r => !r.ok)).toMatchObject({ ok: false, error: { code: 'VERSION_CONFLICT' } });
    expect(value(await service.get({ teacherId: owner, id: created.id, version: 1 })).payload.title).toBe('电学复习资料');
    expect(value(await service.versions({ teacherId: owner, id: created.id })).items).toHaveLength(2);
    expect(await service.get({ teacherId: stranger, id: created.id })).toMatchObject({ ok: false });
    expect(await service.getOriginal({ teacherId: stranger, id: created.id })).toMatchObject({ ok: false });
    expect(await service.update({ teacherId: stranger, id: created.id, expectedVersion: 2, requestId: request(), payload: { title: '越权' } })).toMatchObject({ ok: false });
  });
  it('资料目录搜索/标签/24小时回收恢复可用，拒绝自引用和循环目录', async () => {
    const folderA = value(await service.create({ teacherId: owner, requestId: request(), kind: 'folder', payload: { title: '初中物理' } }));
    const folderB = value(await service.create({ teacherId: owner, requestId: request(), kind: 'folder', parentId: folderA.id, payload: { title: '电学' } }));
    expect(await service.update({ teacherId: owner, id: folderA.id, expectedVersion: 1, requestId: request(), parentId: folderB.id, payload: folderA.payload })).toMatchObject({ ok: false });
    expect(await service.remove({ teacherId: owner, id: folderA.id, expectedVersion: 1, requestId: request() })).toMatchObject({ ok: false });
    const created = value(await resource());
    expect(value(await service.list({ teacherId: owner, query: '电学' })).total).toBeGreaterThan(0);
    const removed = value(await service.remove({ teacherId: owner, id: created.id, expectedVersion: 1, requestId: request() }));
    expect(value(await service.list({ teacherId: owner, kind: 'resource' })).total).toBe(0);
    expect(value(await service.list({ teacherId: owner, deleted: true })).items[0].id).toBe(created.id);
    const restored = value(await service.restore({ teacherId: owner, id: created.id, expectedVersion: removed.version, requestId: request() }));
    expect(restored.deletedAt).toBeNull();
    const removedAgain = value(await service.remove({ teacherId: owner, id: created.id, expectedVersion: restored.version, requestId: request() }));
    await db.teachingContentDocument.update({ where: { id: created.id }, data: { deletedAtTs: new Date(Date.now() - 25 * 60 * 60 * 1000) } });
    expect(await service.restore({ teacherId: owner, id: created.id, expectedVersion: removedAgain.version, requestId: request() })).toMatchObject({ ok: false });
    expect(value(await service.list({ teacherId: owner, deleted: true })).total).toBe(0);
  });
  it('DSH生成学情报告/练习保存复用注册工具；租约护栏与请求作用域生效', async () => {
    const registry = createToolRegistry(); registerTeachingContentTools(registry, { getClient: async () => db, requestScope: 'task-one' });
    const args = { requestId: 'save-once', kind: 'learning_report', payload: { title: '欧姆定律学情报告', markdown: '|环节|分钟|\n|---|---|\n|实验|10|', sourceDocumentIds: [] }, studentId: student };
    const first = value(await registry.execute('content.save', args, { teacherId: owner })) as { id: string };
    expect((value(await registry.execute('content.save', args, { teacherId: owner })) as { id: string }).id).toBe(first.id);
    const next = createToolRegistry(); registerTeachingContentTools(next, { getClient: async () => db, requestScope: 'task-two' });
    expect((value(await next.execute('content.save', args, { teacherId: owner })) as { id: string }).id).not.toBe(first.id);
    const fenced = createToolRegistry(); registerTeachingContentTools(fenced, { getClient: async () => db, requestScope: 'task-expired', writeGuard: async () => { throw new Error('lease expired'); } });
    expect(await fenced.execute('content.save', args, { teacherId: owner })).toMatchObject({ ok: false });
    expect(await db.teachingContentDocument.count({ where: { teacherId: owner } })).toBe(2);
    expect(await registry.execute('content.save', { ...args, requestId: 'bad-raw', kind: 'resource', payload: { title: '原件注入', originalBase64: 'YWJj' } }, { teacherId: owner })).toMatchObject({ ok: false });
    for (const kind of ['answers', 'exam', 'resource', 'folder']) expect(await registry.execute('content.save', { ...args, requestId: `forbidden-${kind}`, kind }, { teacherId: owner })).toMatchObject({ ok: false });
    const protectedResource = value(await resource('不能由模型覆盖的资料'));
    expect(await registry.execute('content.update', { id: protectedResource.id, requestId: 'forbidden-update', expectedVersion: 1, payload: { title: '模型覆盖', extractedText: '错误正文' } }, { teacherId: owner })).toMatchObject({ ok: false });
    expect(value(await service.get({ teacherId: owner, id: protectedResource.id })).version).toBe(1);
    for (const kind of ['learning_report', 'exercise'] as const) expect(value(await service.create({ teacherId: owner, requestId: request(), kind, studentId: student, payload: { title: kind, markdown: '根据已确认材料生成的成果' } })).kind).toBe(kind);
    expect(await service.create({ teacherId: stranger, requestId: request(), kind: 'exercise', studentId: student, payload: { title: '跨账号学生', markdown: '拒绝' } })).toMatchObject({ ok: false });
  });
  it('来源版本变化或删除阻止旧缓存保存，过期原件物理清理并以墓碑阻止旧请求复活', async () => {
    const sourceInput = { teacherId: owner, requestId: request(), kind: 'resource' as const, payload: { title: '引用原始资料', extractedText: '第一次正文', originalBase64: Buffer.from('file').toString('base64') } };
    const source = value(await service.create(sourceInput));
    const reportInput = { teacherId: owner, requestId: request(), kind: 'learning_report' as const, payload: { title: '版本明确的学情报告', markdown: '引用了第一版', sourceDocuments: [{ id: source.id, version: 1 }] } };
    const lesson = value(await service.create(reportInput));
    expect(value(await service.create(reportInput)).id).toBe(lesson.id);
    expect(lesson.payload.sourceReferences).toEqual([{ documentId: source.id, version: 1, title: source.payload.title }]);
    const updated = value(await service.update({ teacherId: owner, id: source.id, expectedVersion: 1, requestId: request(), payload: { title: '引用原始资料', extractedText: '第二次正文' } }));
    expect(await service.create({ ...reportInput, requestId: request() })).toMatchObject({ ok: false, error: { code: 'VERSION_CONFLICT' } });
    value(await service.remove({ teacherId: owner, id: source.id, expectedVersion: updated.version, requestId: request() }));
    expect(await service.create({ ...reportInput, requestId: request(), payload: { ...reportInput.payload, sourceDocuments: [{ id: source.id, version: updated.version }] } })).toMatchObject({ ok: false });
    await db.teachingContentDocument.update({ where: { id: source.id }, data: { deletedAtTs: new Date(Date.now() - 25 * 60 * 60 * 1000) } });
    expect(value(await service.purgeExpired({ teacherId: owner })).purged).toBe(1);
    expect(await db.teachingContentOriginal.count()).toBe(0);
    expect(await service.create(sourceInput)).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(value(await service.get({ teacherId: owner, id: lesson.id })).payload.markdown).toBe('引用了第一版');
  });
  it('OCR私有清单按页幂等补齐失败页，拒绝替换已登记页、错页数、跨账号资产与读取', async () => {
    const original = value(await service.create({ teacherId: owner, requestId: request(), kind: 'resource', payload: { title: '扫描件', originalBase64: Buffer.from('pdf').toString('base64') } }));
    const pages = [];
    for (const teacherId of [owner, owner, stranger]) pages.push(await db.mediaAsset.create({ data: { teacherId, mediaType: 'image', mimeType: 'image/png', sizeBytes: 1, sha256: '0'.repeat(64), originalPath: 'synthetic-only' } }));
    const base = { expectedPageCount: 2, baseSections: [], warnings: [] };
    value(await service.saveRecognition({ teacherId: owner, id: original.id, manifest: { ...base, pages: [{ assetId: pages[0].id, pageNumber: 1 }] } }));
    const next = value(await service.saveRecognition({ teacherId: owner, id: original.id, manifest: { ...base, pages: [{ assetId: pages[1].id, pageNumber: 2 }] } }));
    expect((next.pages as unknown[]).length).toBe(2);
    expect(await service.saveRecognition({ teacherId: owner, id: original.id, manifest: { ...base, pages: [{ assetId: pages[1].id, pageNumber: 1 }] } })).toMatchObject({ ok: false });
    expect(await service.saveRecognition({ teacherId: owner, id: original.id, manifest: { ...base, expectedPageCount: 3, pages: [] } })).toMatchObject({ ok: false });
    expect(await service.saveRecognition({ teacherId: owner, id: original.id, manifest: { ...base, pages: [{ assetId: pages[2].id, pageNumber: 2 }] } })).toMatchObject({ ok: false });
    expect(await service.getRecognition({ teacherId: stranger, id: original.id })).toMatchObject({ ok: false });
    expect(value(await service.get({ teacherId: owner, id: original.id })).payload).not.toHaveProperty('recognitionCiphertext');
    expect((await db.teachingContentOriginal.findUniqueOrThrow({ where: { documentId: original.id } })).recognitionCiphertext).toMatch(/^enc:v1:/);
    await db.mediaAsset.update({ where: { id: pages[0].id }, data: { ocrText: '需要删除的派生正文', ocrStatus: 'completed' } });
    value(await service.remove({ teacherId: owner, id: original.id, expectedVersion: original.version, requestId: request() }));
    await db.teachingContentDocument.update({ where: { id: original.id }, data: { deletedAtTs: new Date(Date.now() - 25 * 60 * 60 * 1000) } });
    value(await service.list({ teacherId: owner }));
    expect(await db.teachingContentOriginal.findUnique({ where: { documentId: original.id } })).toBeNull();
    expect(await db.mediaAsset.findUniqueOrThrow({ where: { id: pages[0].id } })).toMatchObject({ orphanStatus: 'redacted', originalRetentionStatus: 'deleting', ocrText: null });
  });
});

describe('逐题测评与真实统计', () => {
  const questions = [{ id: '1', fullScore: 4, type: '选择题', knowledgePoints: ['电流', '电压'] }, { id: '2', fullScore: 6, type: '计算题', knowledgePoints: ['电流'] }];
  const exam = (title: string, examDate: string) => service.create({ teacherId: owner, requestId: request(), kind: 'exam', payload: { title, examDate, questions } });
  it('CSV逐题录入全量校验失败即回滚；知识点等分/错因/历史比较采用保存的试卷版本', async () => {
    const first = value(await exam('第一次测验', '2026-10-01'));
    const bad = await service.importCsv({ teacherId: owner, studentId: student, examId: first.id, examVersion: 1, csv: 'questionId,score\n1,4\n2,7', requestId: request() });
    expect(bad).toMatchObject({ ok: false });
    expect(await db.teachingContentDocument.count({ where: { kind: 'answers', teacherId: owner } })).toBe(0);
    const answer = value(await service.importCsv({ teacherId: owner, studentId: student, examId: first.id, examVersion: 1,
      csv: 'questionId,score,wrongReason\r\n1,2,"概念,理解"\r\n2,3,"计算错误"', requestId: request() }));
    expect(answer.studentId).toBe(student);
    value(await service.update({ teacherId: owner, id: first.id, expectedVersion: 1, requestId: request(), payload: { ...first.payload, questions: questions.map(q => ({ ...q, fullScore: q.fullScore * 2 })) } }));
    const second = value(await exam('第二次测验', '2026-10-15'));
    value(await service.importCsv({ teacherId: owner, studentId: student, examId: second.id, examVersion: 1, csv: 'questionId,score\n1,4\n2,4', requestId: request() }));
    const analysis = value(await service.analytics({ teacherId: owner, studentId: student }));
    expect(analysis.history.map(h => h.score)).toEqual([5, 8]);
    expect(analysis.history.map(h => h.fullScore)).toEqual([10, 10]);
    expect(analysis.comparison?.rateChange).toBeCloseTo(0.3);
    expect(analysis.knowledgePoints.find(p => p.label === '电压')).toMatchObject({ score: 3, fullScore: 4 });
    expect(analysis.wrongReasons.find(p => p.label === '概念,理解')).toMatchObject({ loss: 2, count: 1 });
    expect(await service.analytics({ teacherId: stranger, studentId: student })).toMatchObject({ ok: false });
    expect(await service.importCsv({ teacherId: owner, studentId: student, examId: first.id, examVersion: 1, csv: 'questionId,score\n1,1\n2,1', requestId: request() })).toMatchObject({ ok: false, error: { code: 'VERSION_CONFLICT' } });
  });
  it('拒绝重复题号、漏题、未知题目、空得分和非有限数，不填充样例数据', async () => {
    const paper = value(await exam('测试卷', '2026-10-01'));
    for (const csv of ['questionId,score\n1,2\n1,3', 'questionId,score\n1,2', 'questionId,score\n1,2\n99,3', 'questionId,score\n1,\n2,2', 'questionId,score\n1,Infinity\n2,2']) {
      expect(await service.importCsv({ teacherId: owner, studentId: student, examId: paper.id, examVersion: 1, csv, requestId: request() })).toMatchObject({ ok: false });
    }
    expect(value(await service.analytics({ teacherId: owner, studentId: student })).history).toEqual([]);
  });
});

describe('主教师与助教有限协作', () => {
  it('备注直接读取递归校验同主教师父项，拒绝循环、断链、未知类型和父项scope不足', async () => {
    const target = value(await service.create({ teacherId: owner, requestId: request(), kind: 'exercise', studentId: student, visibility: 'shared', payload: { title: '备注父项', markdown: '共享练习' } }));
    value(await service.grant({ teacherId: owner, collaboratorTeacherId: assistant, scopes: ['resources', 'artifacts', 'annotations'], studentIds: [student], requestId: request() }));
    const note = value(await service.annotate({ teacherId: assistant, targetId: target.id, markdown: '一级备注', requestId: request() }));
    const nested = value(await service.annotate({ teacherId: assistant, targetId: note.id, markdown: '二级备注', requestId: request() }));
    expect(value(await service.get({ teacherId: assistant, id: nested.id })).id).toBe(nested.id);
    async function blocked() {
      for (const id of [note.id, nested.id]) expect(await service.get({ teacherId: assistant, id })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
      const ids = value(await service.list({ teacherId: assistant, ownerTeacherId: owner })).items.map(row => row.id);
      expect(ids).not.toContain(note.id); expect(ids).not.toContain(nested.id);
      expect(value(await service.get({ teacherId: owner, id: note.id })).id).toBe(note.id);
    }
    await db.teachingContentDocument.update({ where: { id: note.id }, data: { parentId: nested.id } });
    await blocked();
    await db.teachingContentDocument.update({ where: { id: note.id }, data: { parentId: null } });
    await blocked();
    const foreign = value(await service.create({ teacherId: stranger, requestId: request(), kind: 'resource', visibility: 'shared', payload: { title: '另一主教师的共享资料' } }));
    value(await service.grant({ teacherId: stranger, collaboratorTeacherId: assistant, scopes: ['resources', 'annotations'], studentIds: [], requestId: request() }));
    expect(value(await service.get({ teacherId: assistant, id: foreign.id })).id).toBe(foreign.id);
    await db.teachingContentDocument.update({ where: { id: note.id }, data: { parentId: foreign.id } });
    await blocked();
    await db.teachingContentDocument.update({ where: { id: note.id }, data: { parentId: target.id } });
    await db.teachingContentDocument.update({ where: { id: target.id }, data: { kind: 'invalid-kind' } });
    await blocked();
    await db.teachingContentDocument.update({ where: { id: target.id }, data: { kind: 'exercise' } });
    value(await service.grant({ teacherId: owner, collaboratorTeacherId: assistant, scopes: ['annotations'], studentIds: [student], requestId: request() }));
    await blocked();
    value(await service.grant({ teacherId: owner, collaboratorTeacherId: assistant, scopes: ['artifacts', 'annotations'], studentIds: [student], requestId: request() }));
    expect(value(await service.get({ teacherId: assistant, id: nested.id })).id).toBe(nested.id);
  });
  it('按scope+学生授权读取与备注，禁止助教修改主教师内容，撤权立即失效', async () => {
    const shared = value(await service.create({ teacherId: owner, requestId: request(), kind: 'resource', visibility: 'shared', payload: { title: '共享资料' } }));
    const privateResource = value(await resource('私有资料'));
    const assigned = value(await service.create({ teacherId: owner, requestId: request(), kind: 'exercise', studentId: student, visibility: 'shared', payload: { title: '学生甲练习', markdown: '教师版及答案' } }));
    const hidden = value(await service.create({ teacherId: owner, requestId: request(), kind: 'exercise', studentId: unshared, visibility: 'shared', payload: { title: '学生乙练习', markdown: '未授权内容' } }));
    const privateAssigned = value(await service.create({ teacherId: owner, requestId: request(), kind: 'exercise', studentId: student, payload: { title: '已授权学生的私有练习', markdown: '仍须教师明确共享' } }));
    const grant = value(await service.grant({ teacherId: owner, collaboratorEmail: `${assistant}@example.invalid`, scopes: ['resources', 'artifacts', 'annotations'], studentIds: [student], requestId: request() }));
    expect(grant.collaboratorEmail).toBe(`${assistant}@example.invalid`);
    expect(value(await service.get({ teacherId: assistant, id: shared.id })).id).toBe(shared.id);
    expect(value(await service.get({ teacherId: assistant, id: assigned.id })).id).toBe(assigned.id);
    expect(await service.get({ teacherId: assistant, id: privateResource.id })).toMatchObject({ ok: false });
    expect(await service.get({ teacherId: assistant, id: hidden.id })).toMatchObject({ ok: false });
    expect(await service.get({ teacherId: assistant, id: privateAssigned.id })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(value(await service.get({ teacherId: owner, id: privateAssigned.id })).visibility).toBe('private');
    expect(await service.create({ teacherId: assistant, requestId: request(), kind: 'exercise', payload: { title: '不可引用私有内容', markdown: '拒绝保存', sourceDocuments: [{ id: privateAssigned.id, version: privateAssigned.version }] } })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(await service.annotate({ teacherId: assistant, targetId: privateAssigned.id, markdown: '禁止私有内容备注', requestId: request() })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(value(await service.list({ teacherId: assistant, ownerTeacherId: owner })).total).toBe(2);
    expect(value(await service.context({ teacherId: assistant, ownerTeacherId: owner })).items.map(i => i.id)).toEqual(expect.arrayContaining([shared.id, assigned.id]));
    expect(value(await service.context({ teacherId: assistant, ownerTeacherId: owner })).items.map(i => i.id)).not.toContain(privateAssigned.id);
    const note = value(await service.annotate({ teacherId: assistant, targetId: assigned.id, markdown: '建议补充单位检查', requestId: request() }));
    expect(value(await service.annotations({ teacherId: owner, targetId: assigned.id })).items[0].id).toBe(note.id);
    expect(await service.update({ teacherId: assistant, id: assigned.id, expectedVersion: 1, payload: { title: '越权覆盖', markdown: '拒绝' }, requestId: request() })).toMatchObject({ ok: false });
    expect(await service.revoke({ teacherId: stranger, id: grant.id, requestId: request() })).toMatchObject({ ok: false });
    value(await service.revoke({ teacherId: owner, id: grant.id, requestId: request() }));
    expect(await service.get({ teacherId: assistant, id: shared.id })).toMatchObject({ ok: false });
    expect(await service.annotations({ teacherId: assistant, targetId: assigned.id })).toMatchObject({ ok: false });
    expect(await service.annotate({ teacherId: assistant, targetId: assigned.id, markdown: '撤权后备注', requestId: request() })).toMatchObject({ ok: false });
  });
});
