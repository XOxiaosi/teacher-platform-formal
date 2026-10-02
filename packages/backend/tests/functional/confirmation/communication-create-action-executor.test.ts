import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Prisma, type PrismaClient } from '@prisma/client';
import { err, ok } from '@teacher-platform/contracts';
import { createCommunicationCreateActionExecutor } from '../../../src/app/confirmation/communication-create-action-executor.js';
import { createDatabaseConfirmableActionRegistry } from '../../../src/app/confirmation/database-confirmable-action-registry.js';
import { createConfirmationTransactionPort } from '../../../src/app/confirmation/confirmation-transaction-port.js';
import { createConfirmPendingActionUseCase } from '../../../src/app/use-cases/confirm-pending-action/index.js';
import type { ConfirmableActionExecutorInput } from '../../../src/app/confirmation/types.js';
import { createCommunicationService } from '../../../src/features/student-communications/communication-service.js';
import { createIsolatedPostgres, type IsolatedPostgres } from '../../helpers/isolated-postgres.js';
import { createFieldCipher, loadEncryptionKey, decryptFieldValue, decryptJsonFieldValue } from '../../../src/shared/field-encryption/index.js';
import { cipher as proposalCipher, setupProposal, signer } from '../teaching-runtime/teaching-proposal-fixture.js';

const TEACHER_A = 'test-communication-confirm-a';
const TEACHER_B = 'test-communication-confirm-b';
const cipher = createFieldCipher(loadEncryptionKey().key);
let database: IsolatedPostgres;
let prisma: PrismaClient;

async function createStudent(teacherId = TEACHER_A) {
  return prisma.student.create({ data: { teacherId, name: '沟通学生', grade: '高一', source: 'test' } });
}

function createInput(studentId: string, overrides: Record<string, unknown> = {}): ConfirmableActionExecutorInput {
  return {
    pendingActionId: 'pending-communication-1',
    teacherId: TEACHER_A,
    target: { type: 'Student', id: studentId },
    parameters: {
      studentId,
      occurredAt: '2031-02-03T04:05:06.123+08:00',
      summary: '家长来电说明作业订正情况',
      direction: 'two_way',
      channel: 'phone',
      parentType: 'normal',
      parentConcerns: ['作业订正'],
      teacherResponses: ['下节课复查'],
      agreements: ['本周保留错题'],
      followUps: ['复查订正'],
      nextContactAtTs: '2031-02-05T12:00:00+08:00',
      sourceText: '教师原话：刚和家长电话沟通过作业订正。',
      reviewStatus: 'candidate',
      visibility: 'needs_review',
      ...overrides,
    },
  };
}

async function cleanup() {
  const teacherIds = { in: [TEACHER_A, TEACHER_B] };
  await prisma.studentRecordDeletionReceipt.deleteMany({ where: { teacherId: teacherIds } });
  await prisma.communicationDetail.deleteMany({ where: { teacherId: teacherIds } });
  await prisma.studentRecord.deleteMany({ where: { teacherId: teacherIds } });
  await prisma.studentSourceRecord.deleteMany({ where: { teacherId: teacherIds } });
  await prisma.changeLog.deleteMany({ where: { teacherId: teacherIds } });
  await prisma.student.deleteMany({ where: { teacherId: teacherIds } });
}

beforeAll(async () => {
  database = await createIsolatedPostgres();
  prisma = database.prisma;
}, 60_000);

afterAll(async () => {
  await database.cleanup();
}, 30_000);

beforeEach(async () => cleanup());

describe('communications.create confirmation executor', () => {
  it('在同一确认事务内保存待核对沟通、加密来源并通过正式服务回读', async () => {
    const student = await createStudent();
    const input = createInput(student.id);
    const result = await prisma.$transaction(async tx => createCommunicationCreateActionExecutor({ tx, cipher }).execute(input));

    expect(result).toMatchObject({ ok: true, value: {
      summary: expect.stringContaining('待核对记录'),
      references: [
        { type: 'Student', id: student.id },
        { type: 'StudentRecord', id: expect.any(String) },
      ],
    } });
    if (!result.ok) return;

    const recordId = result.value.references.find(reference => reference.type === 'StudentRecord')!.id;
    const persistedRecord = await prisma.studentRecord.findUniqueOrThrow({ where: { id: recordId } });
    expect(persistedRecord.category).toBe('parent_communication');
    expect(persistedRecord.reviewStatus).toBe('candidate');
    expect(persistedRecord.visibility).toBe('needs_review');
    expect(persistedRecord.occurredAtTs).toEqual(new Date('2031-02-02T20:05:06.123Z'));
    expect(persistedRecord.summary).not.toBe('家长来电说明作业订正情况');
    expect(decryptFieldValue(cipher, persistedRecord.summary)).toBe('家长来电说明作业订正情况');
    expect(persistedRecord.sourceRecordId).toBeTruthy();

    const source = await prisma.studentSourceRecord.findUniqueOrThrow({ where: { id: persistedRecord.sourceRecordId! } });
    expect(source.captureStatus).toBe('captured');
    expect(decryptFieldValue(cipher, source.rawText)).toBe('教师原话：刚和家长电话沟通过作业订正。');

    const detail = await prisma.communicationDetail.findUniqueOrThrow({ where: { studentRecordId: recordId } });
    expect(detail.direction).toBe('two_way');
    expect(detail.channel).toBe('phone');
    expect(detail.parentType).toBe('normal');
    expect(decryptJsonFieldValue(cipher, detail.parentConcerns)).toEqual(['作业订正']);
    expect(decryptJsonFieldValue(cipher, detail.teacherResponses)).toEqual(['下节课复查']);
    expect(decryptJsonFieldValue(cipher, detail.agreements)).toEqual(['本周保留错题']);
    expect(decryptJsonFieldValue(cipher, detail.followUps)).toEqual(['复查订正']);
    expect(detail.nextContactAtTs).toEqual(new Date('2031-02-05T04:00:00.000Z'));
    expect(await prisma.changeLog.count({ where: { teacherId: TEACHER_A, source: 'agent' } })).toBe(3);

    const history = await createCommunicationService({ getClient: async () => prisma, cipher }).listRecords({
      teacherId: TEACHER_A, studentId: student.id,
    });
    expect(history).toMatchObject({ ok: true, value: { total: 1, items: [{ record: { id: recordId, reviewStatus: 'candidate' }, detail: {
      direction: 'two_way', channel: 'phone', parentConcerns: ['作业订正'], teacherResponses: ['下节课复查'],
      agreements: ['本周保留错题'], followUps: ['复查订正'],
    } }] } });
  });

  it('跨教师学生和已删除关联记录均拒绝，且不留下沟通正文或审计', async () => {
    const foreignStudent = await createStudent(TEACHER_B);
    const student = await createStudent();
    const redactedRecord = await prisma.studentRecord.create({ data: {
      teacherId: TEACHER_A, studentId: student.id, category: 'lesson_observation',
      summary: '已经删除的关联记录', occurredAtTs: new Date('2031-02-01T00:00:00.000Z'),
      confidence: 'high', reviewStatus: 'rejected', visibility: 'internal_only', importance: 'normal',
      redactedAtTs: new Date('2031-02-02T00:00:00.000Z'),
    } });
    const executor = (tx: Parameters<typeof createCommunicationCreateActionExecutor>[0]['tx']) => createCommunicationCreateActionExecutor({ tx, cipher });

    const foreignResult = await prisma.$transaction(async tx => executor(tx).execute(createInput(foreignStudent.id)));
    expect(foreignResult).toEqual(err({ code: 'NOT_FOUND', message: '学生不存在' }));
    const redactedResult = await prisma.$transaction(async tx => executor(tx).execute(createInput(student.id, { relatedRecordId: redactedRecord.id })));
    expect(redactedResult).toEqual(err({ code: 'NOT_FOUND', message: '关联教学记录不存在或已移除' }));
    expect(await prisma.studentRecord.count({ where: { teacherId: TEACHER_A, category: 'parent_communication' } })).toBe(0);
    expect(await prisma.communicationDetail.count({ where: { teacherId: TEACHER_A } })).toBe(0);
    expect(await prisma.studentSourceRecord.count({ where: { teacherId: TEACHER_A } })).toBe(0);
    expect(await prisma.changeLog.count({ where: { teacherId: TEACHER_A } })).toBe(0);
  });

  it('拒绝伪造 target、可分享状态及缺少来源原话的参数', async () => {
    const student = await createStudent();
    const wrongTarget = await prisma.$transaction(async tx => createCommunicationCreateActionExecutor({ tx, cipher }).execute({
      ...createInput(student.id), target: { type: 'Student', id: 'another-student' },
    }));
    expect(wrongTarget.ok).toBe(false);

    const unsafeVisibility = await prisma.$transaction(async tx => createCommunicationCreateActionExecutor({ tx, cipher }).execute(
      createInput(student.id, { visibility: 'parent_shareable' }),
    ));
    expect(unsafeVisibility.ok).toBe(false);

    const noSource = await prisma.$transaction(async tx => createCommunicationCreateActionExecutor({ tx, cipher }).execute(
      createInput(student.id, { sourceText: ' ' }),
    ));
    expect(noSource.ok).toBe(false);
    expect(await prisma.studentRecord.count({ where: { teacherId: TEACHER_A, category: 'parent_communication' } })).toBe(0);
    expect(await prisma.studentSourceRecord.count({ where: { teacherId: TEACHER_A } })).toBe(0);
    expect(await prisma.changeLog.count({ where: { teacherId: TEACHER_A } })).toBe(0);
  });

  it('末尾审计写入失败时回滚已写沟通明细、来源、记录、前置审计及确认状态', async () => {
    const proposal = await setupProposal(prisma);
    const student = proposal.students[0]!;
    const prepared = await proposal.prepare('communications.create.prepare', {
      studentId: student.id,
      occurredAt: '2031-02-03T04:05:06.123+08:00',
      summary: '家长来电说明作业订正情况',
      direction: 'two_way',
      channel: 'phone',
      parentType: 'normal',
      parentConcerns: ['作业订正'],
      teacherResponses: ['下节课复查'],
      agreements: ['本周保留错题'],
      followUps: ['复查订正'],
      nextContactAtTs: '2031-02-05T12:00:00+08:00',
      sourceText: '教师原话：刚和家长电话沟通过作业订正。',
    }, '记录这次已经完成的家长微信沟通');
    expect(prepared.result.ok).toBe(true);
    const card = await proposal.card();
    const attemptedAuditWrites: string[] = [];

    const transaction = createConfirmationTransactionPort({
      rawPrisma: prisma,
      cipher: proposalCipher,
      registryFactory(tx) {
        const registry = createDatabaseConfirmableActionRegistry(tx, { cipher: proposalCipher });
        return {
          get(actionName) {
            if (actionName !== 'communications.create') return registry.get(actionName);
            const faultingTx = new Proxy(tx, {
              get(target, property) {
                if (property !== 'changeLog') {
                  const value = Reflect.get(target, property, target) as unknown;
                  return typeof value === 'function' ? value.bind(target) : value;
                }
                const delegate = Reflect.get(target, property, target) as Prisma.TransactionClient['changeLog'];
                return new Proxy(delegate, {
                  get(delegateTarget, key) {
                    if (key === 'create') return async (args: Parameters<typeof delegate.create>[0]) => {
                      const module = args.data.module;
                      attemptedAuditWrites.push(module);
                      if (attemptedAuditWrites.length === 3) throw new Error('synthetic final audit outage');
                      return delegate.create(args);
                    };
                    const value = Reflect.get(delegateTarget, key, delegateTarget) as unknown;
                    return typeof value === 'function' ? value.bind(delegateTarget) : value;
                  },
                });
              },
            }) as Prisma.TransactionClient;
            return ok(createCommunicationCreateActionExecutor({ tx: faultingTx, cipher: proposalCipher }));
          },
        };
      },
    });
    const confirm = createConfirmPendingActionUseCase({ actionTokenSigner: signer, transaction });

    const result = await confirm.confirm(card.input);

    expect(result.ok).toBe(false);
    expect(attemptedAuditWrites).toEqual(['student-source-record', 'student-records', 'student-communications']);
    expect(await prisma.pendingAction.findUniqueOrThrow({ where: { id: card.input.pendingActionId } }))
      .toMatchObject({ status: 'pending', consumedAtTs: null });
    expect(await prisma.studentRecord.count({ where: { teacherId: proposal.teacherId, category: 'parent_communication' } })).toBe(0);
    expect(await prisma.communicationDetail.count({ where: { teacherId: proposal.teacherId } })).toBe(0);
    expect(await prisma.studentSourceRecord.count({ where: { teacherId: proposal.teacherId, studentId: student.id } })).toBe(0);
    expect(await prisma.changeLog.count({ where: { teacherId: proposal.teacherId } })).toBe(0);
    expect(await prisma.conversationTurn.count({ where: { teacherId: proposal.teacherId, eventKind: 'pending_action_confirmation_result' } })).toBe(0);
  });
});
