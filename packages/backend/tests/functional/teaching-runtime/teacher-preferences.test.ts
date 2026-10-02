import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createTeacherPreferencesService } from '../../../src/features/teacher-preferences/teacher-preferences-service.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createTeachingTaskRuntimeRunner } from '../../../src/app/teaching-runtime/task-runtime-runner.js';
import { createSyntheticTeachingRuntime } from '../../../src/app/teaching-runtime/synthetic-runtime-driver.js';
import { createFieldCipher, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
const prisma = new PrismaClient(); const teacherId = `preferences-${randomUUID()}`;
const cipher = createFieldCipher(loadEncryptionKey().key);
const service = createTeacherPreferencesService({ getClient: async () => prisma, cipher });
afterAll(async () => {
  await prisma.conversationTurn.deleteMany({ where: { teacherId } }); await prisma.agentExecution.deleteMany({ where: { teacherId } });
  await prisma.taskRuntime.deleteMany({ where: { teacherId } }); await prisma.conversation.deleteMany({ where: { teacherId } });
  await prisma.teacherWorkspacePreference.deleteMany({ where: { teacherId } }); await prisma.$disconnect();
});
describe('teacher preference persistence and runtime context', () => {
  it('encrypts explicit preferences, isolates teachers and rejects stale edits while allowing exact retry', async () => {
    expect(await service.get(teacherId)).toMatchObject({ ok: true, value: { background: '', expression: '', revision: 0 } });
    const input = { background: '初中数学教学', expression: '简洁温和', expectedRevision: 0 };
    expect(await service.save(teacherId, input)).toMatchObject({ ok: true, value: { revision: 1 } });
    const row = await prisma.teacherWorkspacePreference.findUniqueOrThrow({ where: { teacherId } });
    expect(JSON.stringify(row.teachingPreferences)).not.toContain('初中数学');
    expect(await service.get(`${teacherId}-other`)).toMatchObject({ ok: true, value: { background: '', revision: 0 } });
    expect(await service.save(teacherId, input)).toMatchObject({ ok: true, value: { revision: 1 } });
    expect(await service.save(teacherId, { ...input, background: '过期页面内容' })).toMatchObject({ ok: false, error: { code: 'VERSION_CONFLICT' } });
    const outcomes = await Promise.all(['简洁', '详细'].map(expression => service.save(teacherId, { ...input, expression, expectedRevision: 1 })));
    expect(outcomes.filter(result => result.ok)).toHaveLength(1);
  });
  it('reloads saved preferences for each task invocation and clears them without retaining earlier content', async () => {
    const prior = await service.get(teacherId); if (!prior.ok) throw new Error('get');
    const saved = await service.save(teacherId, { background: '数学教师', expression: '先讲具体进步', expectedRevision: prior.value.revision }); if (!saved.ok) throw new Error('save');
    const tasks = createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' });
    const conversation = await tasks.getOrCreateCurrentConversation({ teacherId }); if (!conversation.ok) throw new Error('conversation');
    const driver = createSyntheticTeachingRuntime({ actions: [{ type: 'reply', content: '已核对教学资料' }] }); const run = vi.spyOn(driver, 'run');
    const runner = createTeachingTaskRuntimeRunner({ prisma, cipher, tasks, driver });
    async function invoke() {
      const received = await tasks.receiveMessage({ teacherId, conversationId: conversation.value.id, clientRequestId: randomUUID(), message: '查询学生教学记录' }); if (!received.ok) throw new Error('receive');
      expect(await runner.run({ teacherId, taskId: received.value.task.id })).toMatchObject({ ok: true });
      return received.value;
    }
    const first = await invoke(); expect(run.mock.calls[0][0].teacherPreferences).toMatchObject({ background: '数学教师', expression: '先讲具体进步' });
    expect(run.mock.calls[0][0].message).toBe('查询学生教学记录');
    expect(run.mock.calls[0][0].history.every(turn => !turn.content.includes('先讲具体进步'))).toBe(true);
    const cleared = await service.save(teacherId, { background: '', expression: '', expectedRevision: saved.value.revision }); expect(cleared.ok).toBe(true);
    await invoke(); expect(run.mock.calls[1][0].teacherPreferences).toMatchObject({ background: '', expression: '' });
    expect((await prisma.teacherWorkspacePreference.findUniqueOrThrow({ where: { teacherId } })).teachingPreferences).toBeNull();
    expect((await prisma.conversationTurn.findUniqueOrThrow({ where: { id: first.receipt.userTurnId } })).content).not.toContain('数学教师');
  });
});
