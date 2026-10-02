import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { err, internalError } from '@teacher-platform/contracts';
import { createStudentRecordsService } from '../../../src/features/student-records/student-record-service.js';
import { createStudentSourceRecordService } from '../../../src/features/student-records/student-source-record-service.js';
import { createChangelogService, type ChangelogFactory } from '../../../src/shared/changelog/index.js';
import { AUDIT_FAILURE_PUBLIC_MESSAGE, REVISION_TEACHER_ID as TEACHER_ID, cleanupStudentRecordTests, createStudent, failingChangelogFactory, prisma, service } from './student-record-test-fixtures.js';

const cleanupRevisionTests = () => cleanupStudentRecordTests([TEACHER_ID]);
beforeEach(async () => cleanupRevisionTests());
afterEach(async () => cleanupRevisionTests());
describe('studentRecordsService.updateRecord', () => {
  it('修订生成可追溯版本，保留教师原话、审核状态和分享范围', async () => {
    const studentId = await createStudent(TEACHER_ID, '张三');
    const created = await service.createRecord({
      teacherId: TEACHER_ID, studentId, category: 'lesson_observation',
      summary: '最初整理内容', originalText: '教师原话原样保留：小雨先独立检查了验算步骤。',
    });
    if (!created.ok) return;
    const reviewed = await service.reviewRecord({
      teacherId: TEACHER_ID, studentId, recordId: created.value.id,
      reviewStatus: 'confirmed', visibility: 'parent_shareable',
    });
    if (!reviewed.ok) return;

    const edited = await service.updateRecord({
      teacherId: TEACHER_ID, studentId, recordId: reviewed.value.id,
      expectedUpdatedAt: reviewed.value.updatedAt.toISOString(),
      summary: '修订后的课堂观察', importance: 'critical',
    });
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    expect(edited.value).toMatchObject({
      studentId, category: 'lesson_observation', summary: '修订后的课堂观察',
      importance: 'critical', reviewStatus: 'confirmed', visibility: 'parent_shareable',
      supersedesId: reviewed.value.id, sourceRecordId: created.value.sourceRecordId,
    });
    const old = await prisma.studentRecord.findUniqueOrThrow({ where: { id: reviewed.value.id } });
    expect(old.reviewStatus).toBe('superseded');
    expect(await createStudentSourceRecordService(prisma).getOwnedSource({
      teacherId: TEACHER_ID, sourceRecordId: edited.value.sourceRecordId!,
    })).toMatchObject({ ok: true, value: { rawText: '教师原话原样保留：小雨先独立检查了验算步骤。' } });
    const logs = await prisma.changeLog.findMany({
      where: { teacherId: TEACHER_ID, module: 'student-records', targetId: { in: [reviewed.value.id, edited.value.id] } },
    });
    expect(JSON.stringify(logs)).not.toContain('教师原话原样保留');
    expect(JSON.stringify(logs)).not.toContain('修订后的课堂观察');
  });

  it('过期版本拒绝修订，不覆盖当前正文', async () => {
    const studentId = await createStudent(TEACHER_ID, '张三');
    const created = await service.createRecord({ teacherId: TEACHER_ID, studentId, category: 'general_note', summary: '当前内容' });
    if (!created.ok) return;
    const stale = new Date(created.value.updatedAt.getTime() - 1000).toISOString();
    const result = await service.updateRecord({
      teacherId: TEACHER_ID, studentId, recordId: created.value.id,
      expectedUpdatedAt: stale, summary: '不能写入的过期内容',
    });
    expect(result).toEqual(expect.objectContaining({ ok: false, error: expect.objectContaining({ code: 'VERSION_CONFLICT' }) }));
    expect(await prisma.studentRecord.count({ where: { teacherId: TEACHER_ID } })).toBe(1);
    expect((await service.getOwnedRecord({ teacherId: TEACHER_ID, recordId: created.value.id })).ok).toBe(true);
  });

  it('审计失败时回滚旧版本状态、新版本、来源和审计', async () => {
    const studentId = await createStudent(TEACHER_ID, '张三');
    const created = await service.createRecord({
      teacherId: TEACHER_ID, studentId, category: 'general_note', summary: '原记录', originalText: '原话不外泄',
    });
    if (!created.ok) return;
    const beforeLogs = await prisma.changeLog.count({ where: { teacherId: TEACHER_ID } });
    const failingService = createStudentRecordsService({ getClient: async () => prisma, changelogFactory: failingChangelogFactory });
    const result = await failingService.updateRecord({
      teacherId: TEACHER_ID, studentId, recordId: created.value.id,
      expectedUpdatedAt: created.value.updatedAt.toISOString(), summary: '失败的新正文',
    });
    expect(result).toEqual(err(internalError(AUDIT_FAILURE_PUBLIC_MESSAGE)));
    expect(await prisma.studentRecord.count({ where: { teacherId: TEACHER_ID } })).toBe(1);
    expect(await prisma.studentRecord.findUniqueOrThrow({ where: { id: created.value.id } })).toMatchObject({ reviewStatus: 'candidate' });
    expect(await prisma.changeLog.count({ where: { teacherId: TEACHER_ID } })).toBe(beforeLogs);
    expect(await createStudentSourceRecordService(prisma).getOwnedSource({
      teacherId: TEACHER_ID, sourceRecordId: created.value.sourceRecordId!,
    })).toMatchObject({ ok: true, value: { rawText: '原话不外泄' } });
  });
});

describe('studentRecordsService.supersedeRecord', () => {
  it('取代后旧记录标记为 superseded，新记录 supersedesId 指向旧记录，写两条 ChangeLog', async () => {
    const studentId = await createStudent(TEACHER_ID, '张三');
    const created = await service.createRecord({
      teacherId: TEACHER_ID,
      studentId,
      category: 'general_note',
      summary: '旧摘要',
    });
    if (!created.ok) return;

    const result = await service.supersedeRecord({
      teacherId: TEACHER_ID,
      recordId: created.value.id,
      replacement: { category: 'general_note', summary: '新摘要' },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.id).not.toBe(created.value.id);
    expect(result.value.supersedesId).toBe(created.value.id);
    expect(result.value.studentId).toBe(studentId);
    expect(result.value.summary).toBe('新摘要');

    const oldRecord = await prisma.studentRecord.findUnique({
      where: { id: created.value.id },
    });
    expect(oldRecord).not.toBeNull();
    expect(oldRecord!.reviewStatus).toBe('superseded');

    const updateLog = await prisma.changeLog.findFirst({
      where: {
        teacherId: TEACHER_ID,
        module: 'student-records',
        targetId: created.value.id,
        action: 'update',
      },
    });
    expect(updateLog).not.toBeNull();

    const createLog = await prisma.changeLog.findFirst({
      where: {
        teacherId: TEACHER_ID,
        module: 'student-records',
        targetId: result.value.id,
        action: 'create',
      },
    });
    expect(createLog).not.toBeNull();
  });

  it('拒绝通过通用服务取代为 parent_communication 记录', async () => {
    const studentId = await createStudent(TEACHER_ID, '张三');
    const created = await service.createRecord({
      teacherId: TEACHER_ID,
      studentId,
      category: 'general_note',
      summary: '旧摘要',
    });
    if (!created.ok) return;

    const result = await service.supersedeRecord({
      teacherId: TEACHER_ID,
      recordId: created.value.id,
      replacement: { category: 'parent_communication', summary: '家长沟通摘要' },
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatchObject({ code: 'VALIDATION_ERROR', field: 'category' });
    const unchanged = await prisma.studentRecord.findUniqueOrThrow({ where: { id: created.value.id } });
    expect(unchanged.reviewStatus).toBe('candidate');
  });

  it('旧记录不存在返回 NOT_FOUND', async () => {
    const result = await service.supersedeRecord({
      teacherId: TEACHER_ID,
      recordId: 'nonexistent-record',
      replacement: { category: 'general_note', summary: '新摘要' },
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('NOT_FOUND');
  });

  it('第一条 ChangeLog 返回 Err 时回滚旧状态与新记录', async () => {
    const studentId = await createStudent(TEACHER_ID, '张三');
    const created = await service.createRecord({
      teacherId: TEACHER_ID,
      studentId,
      category: 'general_note',
      summary: '旧摘要',
    });
    if (!created.ok) return;
    const logsBefore = await prisma.changeLog.count({ where: { teacherId: TEACHER_ID } });
    let auditCalls = 0;
    const failFirstAudit: ChangelogFactory = () => ({
      async recordChange() {
        auditCalls += 1;
        return err(internalError('sensitive first audit failure'));
      },
    });
    const failingService = createStudentRecordsService({
      getClient: async () => prisma,
      changelogFactory: failFirstAudit,
    });

    const result = await failingService.supersedeRecord({
      teacherId: TEACHER_ID,
      recordId: created.value.id,
      replacement: { category: 'general_note', summary: '不得落库的新摘要' },
    });

    expect(result).toEqual(err(internalError(AUDIT_FAILURE_PUBLIC_MESSAGE)));
    expect(auditCalls).toBe(1);
    const unchanged = await prisma.studentRecord.findUniqueOrThrow({ where: { id: created.value.id } });
    expect(unchanged.reviewStatus).toBe('candidate');
    expect(await prisma.studentRecord.count({ where: { teacherId: TEACHER_ID } })).toBe(1);
    expect(await prisma.changeLog.count({ where: { teacherId: TEACHER_ID } })).toBe(logsBefore);
  });

  it('第二条 ChangeLog 返回 Err 时回滚旧状态、新记录与首条日志', async () => {
    const studentId = await createStudent(TEACHER_ID, '张三');
    const created = await service.createRecord({
      teacherId: TEACHER_ID,
      studentId,
      category: 'general_note',
      summary: '旧摘要',
    });
    if (!created.ok) return;
    const logsBefore = await prisma.changeLog.count({ where: { teacherId: TEACHER_ID } });
    let auditCalls = 0;
    const failSecondAudit: ChangelogFactory = (client) => ({
      async recordChange(input) {
        auditCalls += 1;
        if (auditCalls === 2) return err(internalError('sensitive second audit failure'));
        return createChangelogService(client).recordChange(input);
      },
    });
    const failingService = createStudentRecordsService({
      getClient: async () => prisma,
      changelogFactory: failSecondAudit,
    });

    const result = await failingService.supersedeRecord({
      teacherId: TEACHER_ID,
      recordId: created.value.id,
      replacement: { category: 'general_note', summary: '不得落库的新摘要' },
    });

    expect(result).toEqual(err(internalError(AUDIT_FAILURE_PUBLIC_MESSAGE)));
    expect(auditCalls).toBe(2);
    const unchanged = await prisma.studentRecord.findUniqueOrThrow({ where: { id: created.value.id } });
    expect(unchanged.reviewStatus).toBe('candidate');
    expect(await prisma.studentRecord.count({ where: { teacherId: TEACHER_ID } })).toBe(1);
    expect(await prisma.changeLog.count({ where: { teacherId: TEACHER_ID } })).toBe(logsBefore);
  });
});
