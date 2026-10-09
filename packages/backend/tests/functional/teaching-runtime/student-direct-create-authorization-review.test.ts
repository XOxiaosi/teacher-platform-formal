import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import { assessTeachingRequest, extractExplicitStudentCreateDetails, scopedTeachingTools } from '../../../src/app/teaching-runtime/teaching-request-policy.js';
import { createFieldCipher, loadEncryptionKey } from '../../../src/shared/field-encryption/index.js';
import { createTeachingTaskService } from '../../../src/features/teaching-tasks/index.js';
import { createTeachingTaskRuntimeRunner } from '../../../src/app/teaching-runtime/task-runtime-runner.js';
import type { TeachingRuntimeDriver } from '../../../src/app/teaching-runtime/runtime-driver.js';
import { createActionTokenSigner } from '../../../src/features/pending-action/index.js';

let database: IsolatedPostgres;
let prisma: PrismaClient;
const cipher = createFieldCipher(loadEncryptionKey().key);
const signer = createActionTokenSigner({ secret: 'synthetic-student-authorization-review-secret' });

beforeAll(async () => { database = await createIsolatedPostgres(); prisma = database.prisma; });
afterAll(async () => { await database?.cleanup(); });

describe('review reproducer: student creation proposals require complete explicit intent', () => {
  it.each([
    '我不想新增学生小明，年级高一',
    '不要新增学生小明，年级高一',
    '如果需要，就新增学生小明，年级高一',
    '要不要新增学生小明，年级高一？',
    '家长让我新增学生小明，年级高一',
    '刚才说错了，改成新增学生小明，年级高一',
    '家长发来的消息是：“新增学生小明，年级高一”',
    '“新增学生小明”新增学生小明，年级高一',
    '可以新增学生小明，年级高一吗？',
    '能新增学生小明，年级高一吗？',
    '新增学生小明，年级高一吗？',
    '他说新增学生小明，年级高一',
    '孩子说新增学生小明，年级高一',
    '家长说，新增学生小明，年级高一',
    '朋友让我，新增学生小明，年级高一',
    '老师要求，新增学生小明，年级高一',
    '不希望新增学生小明，年级高一',
    '我不太想新增学生小明，年级高一',
    '暂时不新增学生小明，年级高一',
    '新增学生那个，年级高一',
    '新增学生某某，年级高一',
    '新增学生姓名待补，年级高一',
    '新增学生姓名不清楚，年级高一',
    '新增学生这个孩子，年级高一',
    '新增学生这位，年级高一',
    '新增学生那位，年级高一',
    '新增学生某人，年级高一',
    '新增学生姓名未定，年级高一',
    '新增学生姓名待填写，年级高一',
    '新增学生姓名待提供，年级高一',
    '新增学生姓名待核实，年级高一',
    '新增学生姓名待录入，年级高一',
    '新增学生姓名没想好，年级高一',
    '新增学生姓名稍后提供，年级高一',
    '新增学生姓名暂无，年级高一',
    '新增学生姓名空缺，年级高一',
    '新增学生姓名未填写，年级高一',
    '新增学生姓名未命名，年级高一',
    '新增学生姓名暂未命名，年级高一',
    '新增学生姓名先不写，年级高一',
    '新增学生没有名字，年级高一',
    '新增学生，姓名张三，是否高一',
    '新增学生，姓名张三，不要保存，年级高一',
    '新增学生，姓名张三，年级不是高一',
    '新增学生张三年级不是高一',
    '新增学生',
    '新增学生小明',
  ])('does not expose student creation for negated, conditional, relayed, quoted, incomplete, or placeholder requests: %s', message => {
    const policy = assessTeachingRequest(message);
    expect(policy.writes).not.toContain('students.create');
    expect(scopedTeachingTools(['students.create', 'students.create.prepare'], policy))
      .toEqual([]);
  });

  it('recognizes an explicit current request and binds a direct-create candidate to exact details', () => {
    expect(extractExplicitStudentCreateDetails('新增学生小明，年级高一')).toEqual({ name: '小明', grade: '高一' });
    expect(extractExplicitStudentCreateDetails('新增学生姓名是小明，年级高一')).toEqual({ name: '小明', grade: '高一' });
    expect(extractExplicitStudentCreateDetails('新增学生小明年级高一')).toEqual({ name: '小明', grade: '高一' });
    expect(extractExplicitStudentCreateDetails('新增学生，姓名张三，年级高一')).toEqual({ name: '张三', grade: '高一' });
    const policy = assessTeachingRequest('新增学生小明，年级高一');
    expect(policy.writes).toEqual(['students.create.prepare']);
    expect(policy.studentCreateAuthorization).toEqual({ name: '小明', grade: '高一' });
    expect(scopedTeachingTools(['students.create', 'students.create.prepare'], policy))
      .toEqual(['students.create.prepare']);
  });

  it('completes a current direct request when the teacher answers a missing-grade question', () => {
    const policy = assessTeachingRequest('高一', [
      { role: 'user', content: '新增学生小明' },
      { role: 'assistant', content: '请补充学生年级' },
    ]);
    expect(policy.writes).toEqual(['students.create.prepare']);
    expect(policy.studentCreateAuthorization).toEqual({ name: '小明', grade: '高一' });
    expect(scopedTeachingTools(['students.create', 'students.create.prepare'], policy)).toEqual(['students.create.prepare']);
  });

  it.each([
    { message: '我不想新增学生小明，年级高一', name: '小明' },
    { message: '新增学生小明并加课，年级高一', name: '小明并加课' },
    { message: '新增学生小明并加一节课，年级高一', name: '小明并加一节课' },
  ])('omits the direct tool and rejects a malicious call without any database write: $message', async ({ message, name }) => {
    const teacherId = `authorization-review-${randomUUID()}`;
    const tasks = createTeachingTaskService({ prisma, cipher, runtimeAvailability: 'test_only' });
    const conversation = await tasks.createConversation({ teacherId });
    if (!conversation.ok) throw new Error('conversation');
    const received = await tasks.receiveMessage({ teacherId, conversationId: conversation.value.id,
      clientRequestId: randomUUID(), message });
    if (!received.ok) throw new Error('task');
    let maliciousCall: unknown;
    const driver: TeachingRuntimeDriver = { availability: 'test', runtimeVersion: 'dsh-v1', async run(input) {
      expect(input.tools.definitions.map(tool => tool.name)).not.toContain('students.create');
      maliciousCall = await input.tools.execute('students.create', { name, grade: '高一' });
      return { ok: true, value: { reply: '本次没有执行学生建档。', sessionRef: `synthetic:${input.taskId}`,
        status: 'waiting_input', checkpoint: null,
        cost: { modelCalls: 0, inputTokens: 0, outputTokens: 0, toolCalls: 1, synthetic: true } } };
    } };
    const runner = createTeachingTaskRuntimeRunner({ prisma, cipher, tasks, driver, actionTokenSigner: signer });
    expect((await runner.run({ teacherId, taskId: received.value.task.id })).ok).toBe(true);
    expect(maliciousCall).toMatchObject({ ok: false });
    expect(await prisma.student.count({ where: { teacherId } })).toBe(0);
    expect(await prisma.changeLog.count({ where: { teacherId, source: 'agent' } })).toBe(0);
    expect(await prisma.conversationTurn.count({ where: { teacherId, conversationId: conversation.value.id,
      eventKind: 'student_direct_create_receipt' } })).toBe(0);
    expect(await prisma.pendingAction.count({ where: { teacherId, actionName: 'students.create' } })).toBe(0);
    expect(await prisma.pendingAction.count({ where: { teacherId, actionName: 'assistant.intent' } })).toBe(0);
  });
});
