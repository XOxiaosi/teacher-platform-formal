import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { ok } from '@teacher-platform/contracts';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createTeachingTaskRuntimeRunner } from '../../../src/app/teaching-runtime/task-runtime-runner.js';
import { createFieldCipher, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createTeachingContentService } from '../../../src/features/teaching-content/index.js';
import { memorySourcesCurrent, sourceRefsCurrent, sourceRefsFromQuery } from '../../../src/features/teaching-tasks/teaching-task-sources.js';
import type { TeachingRuntimeDriver } from '../../../src/app/teaching-runtime/runtime-driver.js';
import { toConfirmationTurnDto } from '../../../src/app/routes/pending-action-response.js';
import { createActionTokenSigner, createPendingActionService } from '../../../src/features/pending-action/index.js';

let database: IsolatedPostgres; let db: PrismaClient;
const cipher = createFieldCipher(loadEncryptionKey().key);
beforeAll(async () => { database = await createIsolatedPostgres(); db = database.prisma; });
afterAll(async () => { await database?.cleanup(); });
function value<T>(result: { ok: true; value: T } | { ok: false; error: unknown }): T {
  if (!result.ok) throw new Error(JSON.stringify(result.error)); return result.value;
}

describe('A22 formal DSH tool integration', () => {
  it('calls content tools through the actual leased runner and persists one encrypted, private exercise', async () => {
    const teacherId = randomUUID();
    const tasks = createTeachingTaskService({ prisma: db, cipher, runtimeAvailability: 'test_only' });
    const conversation = value(await tasks.createConversation({ teacherId }));
    const message = value(await tasks.receiveMessage({ teacherId, conversationId: conversation.id, clientRequestId: randomUUID(), message: '写一份欧姆定律练习并保存' }));
    const driver: TeachingRuntimeDriver = { availability: 'test', runtimeVersion: 'dsh-v1', async run(input) {
      const names = input.tools.definitions.map(tool => tool.name);
      expect(names).toEqual(expect.arrayContaining(['content.context', 'content.classify', 'content.save', 'content.analytics', 'feedback.methodology', 'feedback.saveDraft', 'feedback.reviseDraft']));
      expect(value(await input.tools.execute('content.classify', { fileName: '高一物理必修一欧姆定律练习.pdf' })))
        .toMatchObject({ suggested: { subject: '物理', grade: '高一', volume: '必修一', documentType: '练习' } });
      expect(await db.teachingContentDocument.count({ where: { teacherId } })).toBe(0);
      expect(await input.tools.execute('content.context', {})).toMatchObject({ ok: true });
      const args = { requestId: 'same-output', kind: 'exercise', payload: { title: '欧姆定律', markdown: '## 目标\n理解电流与电压关系。' } };
      const saved = value(await input.tools.execute('content.save', args)) as { id: string };
      expect(value(await input.tools.execute('content.save', args))).toMatchObject({ id: saved.id });
      expect(value(await input.tools.execute('content.list', { kind: 'exercise', page: 1, pageSize: 1 }))).toMatchObject({ total: 1, items: [expect.objectContaining({ id: saved.id })] });
      expect(value(await input.tools.execute('content.list', { kind: 'exercise', page: 2, pageSize: 1 }))).toMatchObject({ total: 1, items: [] });
      return ok({ reply: '练习已保存。', sessionRef: `synthetic:${input.taskId}`, status: 'succeeded', checkpoint: null,
        cost: { modelCalls: 0, inputTokens: 0, outputTokens: 0, toolCalls: 4, synthetic: true } });
    } };
    value(await createTeachingTaskRuntimeRunner({ prisma: db, cipher, tasks, driver }).run({ teacherId, taskId: message.task.id }));
    const rows = await db.teachingContentDocument.findMany({ where: { teacherId } });
    expect(rows).toHaveLength(1); expect(rows[0].visibility).toBe('private');
    expect(rows[0].payloadCiphertext).not.toContain('欧姆定律');
    const content = createTeachingContentService({ getClient: async () => db, cipher });
    expect(await content.get({ teacherId: 'another-teacher', id: rows[0].id })).toMatchObject({ ok: false });
  });

  it('publishes a draft revision after its own read while keeping unrelated sources version-checked', async () => {
    const teacherId = randomUUID();
    const content = createTeachingContentService({ getClient: async () => db, cipher });
    const title = '学情报告';
    const target = value(await content.create({ teacherId, requestId: randomUUID(), kind: 'learning_report',
      payload: { title, markdown: '原有课堂观察' } }));
    const related = value(await content.create({ teacherId, requestId: randomUUID(), kind: 'learning_report',
      payload: { title: '另一份课堂观察', markdown: '独立依据' } }));
    const tasks = createTeachingTaskService({ prisma: db, cipher, runtimeAvailability: 'test_only' });
    const conversation = value(await tasks.createConversation({ teacherId }));
    const message = value(await tasks.receiveMessage({ teacherId, conversationId: conversation.id, clientRequestId: randomUUID(),
      message: '修订学情报告，保留原文并追加后续复查' }));
    const driver: TeachingRuntimeDriver = { availability: 'test', runtimeVersion: 'dsh-v1', async run(input) {
      value(await input.tools.execute('content.list', { kind: 'learning_report' }));
      value(await input.tools.execute('content.get', { id: target.id }));
      value(await input.tools.execute('content.update', { id: target.id, requestId: 'draft-revision', expectedVersion: target.version,
        payload: { title, markdown: '原有课堂观察\n后续复查' } }));
      expect(value(await input.tools.execute('content.get', { id: target.id }))).toMatchObject({ version: target.version + 1,
        payload: { markdown: '原有课堂观察\n后续复查' } });
      return ok({ reply: '已修订。', sessionRef: `synthetic:${input.taskId}`, status: 'succeeded', checkpoint: null,
        cost: { modelCalls: 0, inputTokens: 0, outputTokens: 0, toolCalls: 4, synthetic: true } });
    } };
    expect(value(await createTeachingTaskRuntimeRunner({ prisma: db, cipher, tasks, driver }).run({ teacherId, taskId: message.task.id })))
      .toMatchObject({ status: 'succeeded' });
    expect(value(await content.versions({ teacherId, id: target.id })).items).toHaveLength(2);
    expect(await db.stepReceipt.count({ where: { teacherId, executionId: message.receipt.executionId, status: 'superseded' } })).toBe(2);
    expect(await memorySourcesCurrent(db, teacherId, message.receipt.executionId)).toBe(true);
    value(await content.update({ teacherId, id: related.id, requestId: randomUUID(), expectedVersion: related.version,
      payload: { title: '已变更的独立依据', markdown: '新正文' } }));
    expect(await memorySourcesCurrent(db, teacherId, message.receipt.executionId)).toBe(false);
  });

  it('rechecks shared source versions through the caller authorization and rejects a revoked grant', async () => {
    const owner = randomUUID(); const assistant = randomUUID();
    for (const id of [owner, assistant]) await db.teacherRegistry.create({ data: { id, email: `${id}@example.invalid`, displayName: '合成教师', passwordHash: 'no-login', databaseName: 'synthetic' } });
    const service = createTeachingContentService({ getClient: async () => db, cipher });
    const document = value(await service.create({ teacherId: owner, requestId: randomUUID(), kind: 'resource', visibility: 'shared', payload: { title: '共享资料', extractedText: '电学正文' } }));
    const grant = value(await service.grant({ teacherId: owner, collaboratorTeacherId: assistant, scopes: ['resources'], studentIds: [], requestId: randomUUID() }));
    const read = value(await service.get({ teacherId: assistant, id: document.id }));
    const refs = sourceRefsFromQuery('content.get', {}, read);
    const sourceAccess = { async contentVersion(teacherId: string, id: string) {
      const current = await service.get({ teacherId, id }); return current.ok ? current.value.updatedAt : null;
    } };
    expect(refs).toHaveLength(1); expect(await sourceRefsCurrent(db, assistant, refs, sourceAccess)).toBe(true);
    value(await service.revoke({ teacherId: owner, id: grant.id, requestId: randomUUID() }));
    expect(await sourceRefsCurrent(db, assistant, refs, sourceAccess)).toBe(false);
  });

  it('projects student and memo intent confirmations as text while keeping course confirmations unchanged', async () => {
    const teacherId = randomUUID(); const tasks = createTeachingTaskService({ prisma: db, cipher });
    const conversation = value(await tasks.createConversation({ teacherId }));
    const pending = createPendingActionService({ prisma: db, cipher,
      actionTokenSigner: createActionTokenSigner({ secret: 'a22-synthetic-confirmation-secret-at-least-32-characters' }),
      conversationOwner: { async getOwnedConversation(input) {
        return ok(await db.conversation.findFirst({ where: { id: input.conversationId, teacherId: input.teacherId } }));
      } },
    });
    for (const [toolName, style] of [['students.create.prepare', 'text'], ['memos.prepare', 'text'], ['scheduling.prepare', undefined]] as const) {
      const result = await pending.createPendingAction({ teacherId, conversationId: conversation.id, toolCallId: randomUUID(), actionName: 'assistant.intent',
        target: { type: 'TeacherPreference', id: teacherId }, parameters: { toolName }, beforeSummary: null, afterSummary: '合成确认内容' });
      const prepared = value(result);
      expect(toConfirmationTurnDto(prepared).presentationStyle).toBe(style);
    }
  });
});
