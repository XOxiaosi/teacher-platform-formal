import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createTeacherPreferencesService } from '../../../src/features/teacher-preferences/teacher-preferences-service.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createTeachingTaskRuntimeRunner } from '../../../src/app/teaching-runtime/task-runtime-runner.js';
import { createSyntheticTeachingRuntime } from '../../../src/app/teaching-runtime/synthetic-runtime-driver.js';
import { createFieldCipher, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createActionTokenSigner } from '../../../src/features/pending-action/index.js';
import { createConfirmationTransactionPort } from '../../../src/app/confirmation/confirmation-transaction-port.js';
import { createConfirmPendingActionUseCase } from '../../../src/app/use-cases/confirm-pending-action/index.js';
const prisma = new PrismaClient(); const teacherId = `preferences-${randomUUID()}`;
const cipher = createFieldCipher(loadEncryptionKey().key);
const service = createTeacherPreferencesService({ getClient: async () => prisma, cipher });
afterAll(async () => {
  await prisma.pendingAction.deleteMany({ where: { teacherId } }); await prisma.stepReceipt.deleteMany({ where: { teacherId } });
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
  it('shows an AI preference intent without changing preferences and applies its frozen values once after confirmation', async () => {
    const before = await service.get(teacherId); if (!before.ok) throw new Error('preferences');
    const signer = createActionTokenSigner({ secret: 'synthetic-preference-intent-confirmation-secret-32' });
    const tasks = createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' });
    const conversation = await tasks.createConversation({ teacherId }); if (!conversation.ok) throw new Error('conversation');
    const received = await tasks.receiveMessage({ teacherId, conversationId: conversation.value.id,
      clientRequestId: randomUUID(), message: '表达方式调整为先讲具体进步，教学背景是数学教师' });
    if (!received.ok) throw new Error('receive');
    const args = { background: '数学教师', expression: '先讲具体进步' };
    const run = vi.fn(async (input: Parameters<ReturnType<typeof createSyntheticTeachingRuntime>['run']>[0]) => {
      expect(await input.tools.execute('teacher.preferences.update.prepare', args))
        .toMatchObject({ ok: true, value: { saved: false, status: 'pending_confirmation' } });
      return { ok: true as const, value: { reply: '请确认表达偏好', status: 'succeeded' as const, sessionRef: null, checkpoint: null,
        cost: { modelCalls: 0, inputTokens: 0, outputTokens: 0, toolCalls: 1, synthetic: true } } };
    });
    const runner = createTeachingTaskRuntimeRunner({ prisma, cipher, tasks, actionTokenSigner: signer,
      driver: { availability: 'test', runtimeVersion: 'dsh-v1', run } });
    expect(await runner.run({ teacherId, taskId: received.value.task.id })).toMatchObject({ ok: true });
    expect(await service.get(teacherId)).toEqual(before);
    const row = await prisma.pendingAction.findFirstOrThrow({ where: { teacherId, actionName: 'assistant.intent', status: 'pending' } });
    expect(cipher.tryDecrypt(row.afterSummary)).toContain(args.expression);
    const frozen = { ...args }; args.expression = '模型后续改动未获确认';
    const token = signer.sign(row.id); if (!token.ok) throw new Error('token');
    const confirm = createConfirmPendingActionUseCase({ actionTokenSigner: signer,
      transaction: createConfirmationTransactionPort({ rawPrisma: prisma, cipher }) });
    const input = { teacherId, pendingActionId: row.id, actionToken: token.value };
    expect(await confirm.confirm({ ...input, teacherId: `${teacherId}-foreign` })).toMatchObject({ ok: false });
    expect(await service.get(teacherId)).toEqual(before);
    const saved = await confirm.confirm(input); expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true });
    expect(await service.get(teacherId)).toEqual({ ok: true, value: { ...frozen, revision: before.value.revision + 1 } });
    expect(await confirm.confirm(input)).toEqual(saved);
    expect(await service.get(teacherId)).toEqual({ ok: true, value: { ...frozen, revision: before.value.revision + 1 } });
    expect(run).toHaveBeenCalledTimes(1);
    expect(await prisma.conversationTurn.count({ where: { teacherId, eventKind: 'agent_auto_save_receipt' } })).toBe(0);
  });
});
