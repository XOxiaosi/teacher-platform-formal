import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { ok } from '@teacher-platform/contracts';
import { createToolRegistry } from '../../../src/shared/tool-registry/index.js';
import { createActionTokenSigner } from '../../../src/features/pending-action/index.js';
import { createFieldCipher } from '../../../src/shared/field-encryption/index.js';
import { registerTeachingProposals } from '../../../src/app/teaching-runtime/teaching-proposals.js';
import { assessTeachingRequest } from '../../../src/app/teaching-runtime/teaching-request-policy.js';
import { parseStudentIntake, validateStudentIntakeAuthorization } from '../../../src/app/teaching-runtime/student-intake-parser.js';
import { createTeachingQueryTools } from '../../../src/app/teaching-runtime/teaching-query-tools.js';
import { intakeAuthorizationFromSource } from '../../../src/app/teaching-runtime/source-intake-authorization.js';
import { TEACHING_CAPABILITIES } from '../../../src/app/teaching-runtime/teaching-capabilities.js';

const teacherId = 'teacher-a';
const students = [{ key: 'a', name: '小a', grade: '高二' }, { key: 'b', name: '小吧', grade: '高二' }];
const source = '加两个学生一个小a一个小吧，都是高二新生';
const now = new Date('2026-11-11T08:00:00Z');

describe('phase 1 offline guard regressions', () => {
  it('does not create intake permission from confirmed model arguments', async () => {
    const create = vi.fn();
    const db = { conversation: { findFirst: vi.fn(async () => ({ id: 'c' })) },
      $queryRaw: vi.fn(async () => [{ now }]), student: { create } } as unknown as PrismaClient;
    const registry = createToolRegistry();
    const args = { students, historySessions: [] };
    registerTeachingProposals(registry, { getClient: async () => db, teacherId, conversationId: 'c',
      cipher: createFieldCipher(Buffer.alloc(32, 7)), signer: createActionTokenSigner({ secret: 'synthetic-test-secret-longer-than-32-bytes' }),
      confirmedIntent: { toolName: 'students.intake.prepare', args } });
    const result = await registry.execute('students.intake.prepare', args, { teacherId });
    expect(result).toMatchObject({ ok: false, error: { message: '当前教师消息未授权复合建档' } });
    expect(create).not.toHaveBeenCalled();
  });

  it('rejects a payment added by the model when the source only asks to create students', () => {
    const grant = assessTeachingRequest(source).intakeAuthorization;
    expect(grant).toBeDefined();
    const parsed = parseStudentIntake({ students: [{ ...students[0], payment: { amount: 1000, units: 10,
      paidAt: '2026-11-11T12:00:00+08:00' } }, students[1]] }, now);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error('invalid fixture');
    expect(validateStudentIntakeAuthorization(parsed.value, grant)).toMatchObject({ ok: false });
  });

  it('rejects an existing student ID supplied only by the model', () => {
    const grant = assessTeachingRequest(source).intakeAuthorization;
    const parsed = parseStudentIntake({ students: [{ ...students[0], studentId: 'other-student' }, students[1]] }, now);
    if (!parsed.ok) throw new Error('invalid fixture');
    expect(validateStudentIntakeAuthorization(parsed.value, grant)).toMatchObject({ ok: false });
  });

  it('recognizes the student and payment requested in the original source', () => {
    const message = '新增学生审计合成生，年级高一，登记缴费1000元购买10次课，付款时间2020年9月1日10:00';
    expect(assessTeachingRequest(message).intakeAuthorization).toMatchObject({
      students: [{ name: '审计合成生', grade: '高一' }], writes: expect.arrayContaining(['students.create.prepare', 'payments.create.prepare']),
    });
  });

  it('authorizes a single explicit student only for creation', () => {
    expect(intakeAuthorizationFromSource('新增学生林安，年级高三')).toEqual({
      students: [{ name: '林安', grade: '高三' }], writes: ['students.create.prepare'],
    });
    expect(intakeAuthorizationFromSource('不要新增学生林安，年级高三')).toBeUndefined();
  });

  it('recognizes a source that requests a new student, payment and weekly class', () => {
    const message = `${source}，小a在2020年9月1日缴费500元预交10次，每周六下午2-4上课，2032年10月30日开始至11月27日结束`;
    expect(assessTeachingRequest(message).intakeAuthorization).toMatchObject({
      students: [{ name: '小a', grade: '高二' }, { name: '小吧', grade: '高二' }],
      writes: expect.arrayContaining(['students.create.prepare', 'payments.create.prepare', 'scheduling.prepare']),
    });
  });

  it('accepts an empty history array as no historical write', () => {
    expect(parseStudentIntake({ students, historySessions: [] }, now)).toMatchObject({ ok: true, value: { historySessions: [] } });
  });

  it('binds a catalogue read to the authenticated teacher and rejects teacher overrides', async () => {
    const registry = createToolRegistry();
    const handler = vi.fn(async (_args, context) => ok({ teacherId: context.teacherId }));
    registry.register({ name: 'students.get', sideEffect: 'read', description: '查询学生', parameters: { type: 'object' } }, handler);
    const tools = createTeachingQueryTools(registry, teacherId);
    expect(await tools.execute('students.get', { teacherId: 'teacher-b' })).toMatchObject({ ok: false });
    expect(handler).not.toHaveBeenCalled();
    expect(await tools.execute('students.get', { studentId: 'one' })).toMatchObject({ ok: true, value: { teacherId } });
  });

  it('does not admit a registered external send tool into the teaching catalogue', async () => {
    const registry = createToolRegistry();
    const send = vi.fn(async () => ok({ sent: true }));
    registry.register({ name: 'students.sendExternal', sideEffect: 'create', description: '外发', parameters: { type: 'object' } }, send);
    const tools = createTeachingQueryTools(registry, teacherId);
    expect(TEACHING_CAPABILITIES.some(tool => /sendExternal/i.test(tool.name))).toBe(false);
    expect(await tools.execute('students.sendExternal', {})).toMatchObject({ ok: false });
    expect(send).not.toHaveBeenCalled();
  });
});
