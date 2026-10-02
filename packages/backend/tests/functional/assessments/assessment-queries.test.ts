import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { createAssessmentService } from '../../../src/features/assessments/assessment-service.js';

const prisma = new PrismaClient();
const service = createAssessmentService(prisma);

const TEACHER_ID = 'test-teacher-assessments-queries';
const OTHER_TEACHER_ID = 'test-teacher-assessments-queries-other';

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

describe('assessmentService.listByStudent', () => {
  it('按 occurredAtTs 降序返回并带 reviewStatus', async () => {
    const student = await createStudent(TEACHER_ID, '张三');
    const early = await service.createScoreRecord({
      teacherId: TEACHER_ID,
      studentId: student.id,
      subject: '数学',
      score: 80,
      examDate: new Date('2026-03-01T00:00:00.000Z'),
    });
    const late = await service.createScoreRecord({
      teacherId: TEACHER_ID,
      studentId: student.id,
      subject: '数学',
      score: 95,
      examDate: new Date('2026-06-01T00:00:00.000Z'),
    });
    if (!early.ok || !late.ok) return;

    const result = await service.listByStudent({
      teacherId: TEACHER_ID,
      studentId: student.id,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.total).toBe(2);
    expect(result.value.items).toHaveLength(2);
    expect(result.value.items[0].record.id).toBe(late.value.record.id);
    expect(result.value.items[1].record.id).toBe(early.value.record.id);
    expect(result.value.items[0].record.reviewStatus).toBe('candidate');
  });

  it('分页：page/pageSize 生效且 total 为全部数量', async () => {
    const student = await createStudent(TEACHER_ID, '李四');
    for (let i = 0; i < 3; i += 1) {
      await service.createScoreRecord({
        teacherId: TEACHER_ID,
        studentId: student.id,
        subject: '数学',
        score: 80 + i,
        examDate: new Date(`2026-04-0${i + 1}T00:00:00.000Z`),
      });
    }

    const page1 = await service.listByStudent({
      teacherId: TEACHER_ID,
      studentId: student.id,
      page: 1,
      pageSize: 2,
    });
    expect(page1.ok).toBe(true);
    if (!page1.ok) return;
    expect(page1.value.items).toHaveLength(2);
    expect(page1.value.total).toBe(3);

    const page2 = await service.listByStudent({
      teacherId: TEACHER_ID,
      studentId: student.id,
      page: 2,
      pageSize: 2,
    });
    expect(page2.ok).toBe(true);
    if (!page2.ok) return;
    expect(page2.value.items).toHaveLength(1);
    expect(page2.value.total).toBe(3);
  });

  it('不返回其他学生的成绩', async () => {
    const mine = await createStudent(TEACHER_ID, '我的学生');
    const other = await createStudent(TEACHER_ID, '同老师另一学生');
    await service.createScoreRecord({
      teacherId: TEACHER_ID,
      studentId: mine.id,
      subject: '数学',
      score: 90,
    });
    await service.createScoreRecord({
      teacherId: TEACHER_ID,
      studentId: other.id,
      subject: '英语',
      score: 70,
    });

    const result = await service.listByStudent({
      teacherId: TEACHER_ID,
      studentId: mine.id,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.total).toBe(1);
    expect(result.value.items[0].record.studentId).toBe(mine.id);
  });
});

describe('assessmentService.getOwnedDetail', () => {
  it('返回归属明细', async () => {
    const student = await createStudent(TEACHER_ID, '张三');
    const created = await service.createScoreRecord({
      teacherId: TEACHER_ID,
      studentId: student.id,
      subject: '数学',
      score: 95,
    });
    if (!created.ok) return;

    const result = await service.getOwnedDetail({
      teacherId: TEACHER_ID,
      studentRecordId: created.value.record.id,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.score).toBe(95);
    expect(result.value.studentRecordId).toBe(created.value.record.id);
  });

  it('owner 隔离：跨 teacher 查明细返回 NOT_FOUND', async () => {
    const student = await createStudent(TEACHER_ID, '李四');
    const created = await service.createScoreRecord({
      teacherId: TEACHER_ID,
      studentId: student.id,
      subject: '数学',
      score: 95,
    });
    if (!created.ok) return;

    const result = await service.getOwnedDetail({
      teacherId: OTHER_TEACHER_ID,
      studentRecordId: created.value.record.id,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('NOT_FOUND');
  });
});
