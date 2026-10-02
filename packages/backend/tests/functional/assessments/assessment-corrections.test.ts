import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { err, internalError } from '@teacher-platform/contracts';
import { createAssessmentService } from '../../../src/features/assessments/assessment-service.js';
import { defaultChangelogFactory, type ChangelogFactory } from '../../../src/shared/changelog/index.js';
import {
  createFieldCipher,
  FIELD_ENCRYPTION_MISSING_KEY_WRITE_MESSAGE,
  loadEncryptionKey,
} from '../../../src/shared/field-encryption/index.js';

const prisma = new PrismaClient();
const service = createAssessmentService(prisma);
// P8 phase-3 批2：测试密钥 cipher（与 setup 注入同钥）——校验 DB 密文可解密
const cipher = createFieldCipher(loadEncryptionKey().key);

const TEACHER_ID = 'test-teacher-assessments-correction';
const OTHER_TEACHER_ID = 'test-teacher-assessments-correction-other';
const AUDIT_SECRET = 'database audit failure detail';
const UNKNOWN_SECRET = 'unknown storage failure detail';

function createAssessmentServiceWithoutKey() {
  const originalKey = process.env.ENCRYPTION_KEY;
  delete process.env.ENCRYPTION_KEY;
  try {
    return createAssessmentService(prisma);
  } finally {
    if (originalKey === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = originalKey;
  }
}

function failChangelogAt(failureAt: number): ChangelogFactory {
  let callCount = 0;
  return (client) => {
    const changelog = defaultChangelogFactory(client);
    return {
      async recordChange(input) {
        callCount += 1;
        if (callCount === failureAt) return err(internalError(AUDIT_SECRET));
        return changelog.recordChange(input);
      },
    };
  };
}

async function createStudent(teacherId: string, name: string) {
  return prisma.student.create({
    data: { teacherId, name, grade: '高三' },
  });
}

async function cleanup() {
  const teacherIds = { in: [TEACHER_ID, OTHER_TEACHER_ID] };
  await prisma.assessmentDetail.deleteMany({ where: { teacherId: teacherIds } });
  await prisma.studentRecord.deleteMany({ where: { teacherId: teacherIds } });
  await prisma.studentSourceRecord.deleteMany({ where: { teacherId: teacherIds } });
  await prisma.changeLog.deleteMany({ where: { teacherId: teacherIds } });
  await prisma.student.deleteMany({ where: { teacherId: teacherIds } });
}

beforeEach(async () => {
  await cleanup();
});

afterEach(async () => {
  await cleanup();
});

describe('assessmentService.correctScoreRecord', () => {
  it('纠正后旧记录 superseded，新记录 supersedesId 指向旧记录', async () => {
    const student = await createStudent(TEACHER_ID, '张三');
    const created = await service.createScoreRecord({
      teacherId: TEACHER_ID,
      studentId: student.id,
      subject: '数学',
      score: 95,
    });
    if (!created.ok) return;

    const corrected = await service.correctScoreRecord({
      teacherId: TEACHER_ID,
      oldRecordId: created.value.record.id,
      subject: '数学',
      score: 98,
    });

    expect(corrected.ok).toBe(true);
    if (!corrected.ok) return;
    expect(corrected.value.record.supersedesId).toBe(created.value.record.id);
    expect(corrected.value.record.id).not.toBe(created.value.record.id);

    const oldPersisted = await prisma.studentRecord.findUniqueOrThrow({
      where: { id: created.value.record.id },
    });
    expect(oldPersisted.reviewStatus).toBe('superseded');

    // 新记录也带明细
    const newDetail = await prisma.assessmentDetail.findUniqueOrThrow({
      where: { studentRecordId: corrected.value.record.id },
    });
    expect(newDetail.score).toBe(98);
  });

  it.each([1, 2, 3, 4])('第 %i 个审计写入 Err 时纠正链整体回滚且不泄露底层错误', async (failureAt) => {
    const student = await createStudent(TEACHER_ID, `纠正回滚-${failureAt}`);
    const created = await service.createScoreRecord({
      teacherId: TEACHER_ID,
      studentId: student.id,
      subject: '数学',
      score: 80,
    });
    if (!created.ok) return;
    const baselineLogCount = await prisma.changeLog.count({ where: { teacherId: TEACHER_ID } });

    const failingService = createAssessmentService({
      getClient: async () => prisma,
      cipher,
      changelogFactory: failChangelogAt(failureAt),
    });
    const corrected = await failingService.correctScoreRecord({
      teacherId: TEACHER_ID,
      oldRecordId: created.value.record.id,
      subject: '数学',
      score: 82,
      sourceText: '数学成绩纠正为 82 分',
    });

    expect(corrected.ok).toBe(false);
    if (corrected.ok) return;
    expect(corrected.error).toEqual(expect.objectContaining({
      code: 'INTERNAL_ERROR',
      message: '纠正成绩记录失败',
    }));
    expect(corrected.error.message).not.toContain(AUDIT_SECRET);
    expect((await prisma.studentRecord.findUniqueOrThrow({
      where: { id: created.value.record.id },
    })).reviewStatus).toBe('candidate');
    expect(await prisma.studentSourceRecord.count({ where: { teacherId: TEACHER_ID } })).toBe(0);
    expect(await prisma.studentRecord.count({ where: { teacherId: TEACHER_ID } })).toBe(1);
    expect(await prisma.assessmentDetail.count({ where: { teacherId: TEACHER_ID } })).toBe(1);
    expect(await prisma.changeLog.count({ where: { teacherId: TEACHER_ID } })).toBe(baselineLogCount);
  });

  it('缺少字段加密密钥时纠正保留 SAFETY_BLOCK 且旧记录不变', async () => {
    const student = await createStudent(TEACHER_ID, '纠正缺钥');
    const created = await service.createScoreRecord({
      teacherId: TEACHER_ID,
      studentId: student.id,
      subject: '数学',
      score: 80,
    });
    if (!created.ok) return;
    const baselineLogCount = await prisma.changeLog.count({ where: { teacherId: TEACHER_ID } });

    const result = await createAssessmentServiceWithoutKey().correctScoreRecord({
      teacherId: TEACHER_ID,
      oldRecordId: created.value.record.id,
      subject: '数学',
      score: 82,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('INTERNAL_ERROR');
    expect(result.error.message).toBe(FIELD_ENCRYPTION_MISSING_KEY_WRITE_MESSAGE);
    expect((await prisma.studentRecord.findUniqueOrThrow({
      where: { id: created.value.record.id },
    })).reviewStatus).toBe('candidate');
    expect(await prisma.studentRecord.count({ where: { teacherId: TEACHER_ID } })).toBe(1);
    expect(await prisma.assessmentDetail.count({ where: { teacherId: TEACHER_ID } })).toBe(1);
    expect(await prisma.changeLog.count({ where: { teacherId: TEACHER_ID } })).toBe(baselineLogCount);
  });

  it('纠正时未知底层异常固定泛化且不泄露 message', async () => {
    const student = await createStudent(TEACHER_ID, '纠正未知异常');
    const created = await service.createScoreRecord({
      teacherId: TEACHER_ID,
      studentId: student.id,
      subject: '数学',
      score: 80,
    });
    if (!created.ok) return;
    const unknownCipher = {
      ...cipher,
      encrypt() {
        throw new Error(UNKNOWN_SECRET);
      },
    };
    const unknownFailureService = createAssessmentService({
      getClient: async () => prisma,
      cipher: unknownCipher,
    });

    const result = await unknownFailureService.correctScoreRecord({
      teacherId: TEACHER_ID,
      oldRecordId: created.value.record.id,
      subject: '数学',
      score: 82,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toEqual(expect.objectContaining({
      code: 'INTERNAL_ERROR',
      message: '纠正成绩记录失败',
    }));
    expect(result.error.message).not.toContain(UNKNOWN_SECRET);
    expect((await prisma.studentRecord.findUniqueOrThrow({
      where: { id: created.value.record.id },
    })).reviewStatus).toBe('candidate');
    expect(await prisma.studentRecord.count({ where: { teacherId: TEACHER_ID } })).toBe(1);
  });

  it('纠正不存在的记录返回 NOT_FOUND', async () => {
    const result = await service.correctScoreRecord({
      teacherId: TEACHER_ID,
      oldRecordId: 'nonexistent',
      score: 90,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('NOT_FOUND');
  });

  it('若记录在纠正事务开始前被删除，CAS 阻止生成新的成绩记录', async () => {
    const student = await createStudent(TEACHER_ID, '删除并发纠正');
    const created = await service.createScoreRecord({
      teacherId: TEACHER_ID,
      studentId: student.id,
      subject: '数学',
      score: 80,
    });
    if (!created.ok) return;

    const originalTransaction = prisma.$transaction.bind(prisma);
    let redacted = false;
    const raceClient = new Proxy(prisma, {
      get(target, property, receiver) {
        if (property === '$transaction') {
          return async (...args: unknown[]) => {
            if (!redacted) {
              redacted = true;
              const redactedAtTs = new Date();
              await prisma.studentRecord.update({
                where: { id: created.value.record.id },
                data: { redactedAtTs, updatedAtTs: redactedAtTs, reviewStatus: 'rejected', visibility: 'internal_only' },
              });
            }
            return (originalTransaction as unknown as (...values: unknown[]) => Promise<unknown>)(...args);
          };
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as unknown as PrismaClient;
    const racingService = createAssessmentService({ getClient: async () => raceClient, cipher });

    const result = await racingService.correctScoreRecord({
      teacherId: TEACHER_ID,
      oldRecordId: created.value.record.id,
      subject: '数学',
      score: 82,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('VERSION_CONFLICT');
    expect(await prisma.studentRecord.count({ where: { teacherId: TEACHER_ID } })).toBe(1);
    expect(await prisma.assessmentDetail.count({ where: { teacherId: TEACHER_ID } })).toBe(1);
    const persisted = await prisma.studentRecord.findUniqueOrThrow({ where: { id: created.value.record.id } });
    expect(persisted.redactedAtTs).not.toBeNull();
    expect(persisted.reviewStatus).toBe('rejected');
  });

  it('纠正非 assessment 记录返回 VALIDATION_ERROR', async () => {
    const student = await createStudent(TEACHER_ID, '李四');
    const other = await prisma.studentRecord.create({
      data: {
        teacherId: TEACHER_ID,
        studentId: student.id,
        category: 'general_note',
        occurredAtTs: new Date('2026-01-01T00:00:00.000Z'),
        summary: '普通记录',
        confidence: 'medium',
        reviewStatus: 'candidate',
        visibility: 'needs_review',
        importance: 'normal',
      },
    });

    const result = await service.correctScoreRecord({
      teacherId: TEACHER_ID,
      oldRecordId: other.id,
      score: 90,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('VALIDATION_ERROR');
  });

  it('纠正已 superseded 记录返回 VALIDATION_ERROR', async () => {
    const student = await createStudent(TEACHER_ID, '王五');
    const created = await service.createScoreRecord({
      teacherId: TEACHER_ID,
      studentId: student.id,
      subject: '数学',
      score: 95,
    });
    if (!created.ok) return;
    await service.correctScoreRecord({
      teacherId: TEACHER_ID,
      oldRecordId: created.value.record.id,
      subject: '数学',
      score: 98,
    });

    const again = await service.correctScoreRecord({
      teacherId: TEACHER_ID,
      oldRecordId: created.value.record.id,
      subject: '数学',
      score: 99,
    });

    expect(again.ok).toBe(false);
    if (again.ok) return;
    expect(again.error.code).toBe('VALIDATION_ERROR');
  });

  it('纠正时 previousScore 覆盖旧值', async () => {
    const student = await createStudent(TEACHER_ID, '吴十');
    const created = await service.createScoreRecord({
      teacherId: TEACHER_ID,
      studentId: student.id,
      subject: '物理',
      score: 83,
      previousScore: 76,
    });
    if (!created.ok) return;
    expect(created.value.detail.previousScore).toBe(76);

    const corrected = await service.correctScoreRecord({
      teacherId: TEACHER_ID,
      oldRecordId: created.value.record.id,
      subject: '物理',
      score: 85,
      previousScore: 80,
    });

    expect(corrected.ok).toBe(true);
    if (!corrected.ok) return;
    expect(corrected.value.detail.previousScore).toBe(80);

    const persisted = await prisma.assessmentDetail.findUniqueOrThrow({
      where: { studentRecordId: corrected.value.record.id },
    });
    expect(persisted.previousScore).toBe(80);
  });
});
