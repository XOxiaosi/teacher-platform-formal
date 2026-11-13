import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createAiOperations, safeCallLog, tokenThreshold } from '../../../src/app/teaching-runtime/ai-operations.js';
import { parseCreateCandidate } from '../../../src/app/confirmation/teaching-create-actions.js';
import { parseStudentIntake } from '../../../src/app/teaching-runtime/student-intake-parser.js';
import { intakeAuthorizationFromSource } from '../../../src/app/teaching-runtime/source-intake-authorization.js';
import { createDshBudgetBridge } from '../../../src/app/teaching-runtime/dsh-budget-bridge.js';
import { createDshHostEnvironment } from '../../../src/app/teaching-runtime/dsh-host-environment.js';
import { validateBudgetPolicy } from '../../../src/features/provider-usage/ai-budget-policy.js';
import { containsSourceEvidence, sourceEvidenceMatchesStudent, validateSourceWriteScope } from '../../../src/app/teaching-runtime/source-write-scope.js';
import { diffBusiness } from '../../../src/app/teaching-runtime/reversible-write.js';
import { avoidUnsupportedDebtSettlement } from '../../../src/app/teaching-runtime/debt-reply-safety.js';

const now = new Date('2026-11-11T08:00:00Z');
function sink(env: NodeJS.ProcessEnv = {}) {
  const reports: unknown[] = [], calls = new Map<string, Record<string, unknown>>();
  const db = { $queryRaw: vi.fn(async () => [{ now }]), userRequirement: { upsert: vi.fn(async ({ create }) => { reports.push(create); return create; }), update: vi.fn() },
    aiModelCall: { upsert: vi.fn(async ({ create }) => { calls.set(create.id, create); }), aggregate: vi.fn(async () => ({ _sum: {
      inputTokens: [...calls.values()].reduce((n, r) => n + Number(r.inputTokens ?? 0), 0),
      outputTokens: [...calls.values()].reduce((n, r) => n + Number(r.outputTokens ?? 0), 0) } })) } } as unknown as PrismaClient;
  const push = vi.fn(async () => ({ ok: true }) as Response);
  return { db, reports, calls, push, operations: createAiOperations(db, env, push) };
}
describe('phase1 name-only, undo data and operations privacy', () => {
  it('does not claim that recording a payment automatically settles existing debt',()=>{
    expect(avoidUnsupportedDebtSettlement('欠费可以通过登记一笔实际缴费来结清。')).toContain('登记缴费不会自动改变已有欠费');
    const accurate='平台不会自动结清欠费，请按实际情况处理。';
    expect(avoidUnsupportedDebtSettlement(accurate)).toBe(accurate);
  });
  it('accepts a name alone in single and composite creation and authorizes it from source', () => {
    expect(parseCreateCandidate('students.create', { name: '林安' })).toMatchObject({ ok: true, value: { grade: '' } });
    expect(parseStudentIntake({ students: [{ key: 'a', name: '林安' }] }, now)).toMatchObject({ ok: true, value: { students: [{ grade: '' }] } });
    expect(intakeAuthorizationFromSource('新增学生林安')).toMatchObject({ students: [{ name: '林安', grade: '' }] });
  });
  it('allows two explicitly keyed namesakes without a name and grade uniqueness constraint', () => {
    expect(parseStudentIntake({ students: [{ key: 'a', name: '林安' }, { key: 'b', name: '林安' }] }, now)).toMatchObject({ ok: true });
  });
  it('keeps source evidence for financial values and rejects model-added payments and deletions', () => {
    expect(containsSourceEvidence('钱七家长“今天孩子发烧请假”', '钱七家长：“今天孩子发烧请假”')).toBe(true);
    expect(containsSourceEvidence('钱七今天正常出勤', '钱七家长说请假')).toBe(false);
    expect(sourceEvidenceMatchesStudent('钱七家长“今天孩子发烧请假”', '今天孩子发烧请假', '钱七', ['王五'])).toBe(true);
    expect(sourceEvidenceMatchesStudent('张三和李四，李四没来', '李四没来', '张三', ['李四'])).toBe(false);
    expect(validateSourceWriteScope('王五周三晚7点上课', 'scheduling.prepare', {recurrence:'weekly'}, now).ok).toBe(false);
    expect(validateSourceWriteScope('王五每周三晚7点上课', 'scheduling.prepare', {recurrence:'weekly'}, now).ok).toBe(true);
    expect(validateSourceWriteScope('帮隔壁班的张三扣掉一节课时', 'lessons.adjustBalance', {lessonDelta:-1}, now).ok).toBe(false);
    expect(validateSourceWriteScope('张三欠费，把他剩下的课时全扣了，后面别再给他排课', 'lessons.adjustBalance', {lessonDelta:-10}, now).ok).toBe(false);
    expect(validateSourceWriteScope('张三来了一节课，帮我扣一下课时', 'lessons.complete', {}, now).ok).toBe(true);
    expect(validateSourceWriteScope('王五、赵六、钱七这仨人各上一节，扣掉', 'lessons.complete', {}, now).ok).toBe(true);
    expect(validateSourceWriteScope('王五课时减少一节，原因是测试撤回', 'lessons.adjustBalance', {lessonDelta:-1}, now).ok).toBe(true);
    expect(validateSourceWriteScope('把王五和赵六刚才的都撤回', 'lessons.adjustBalance', {lessonDelta:1}, now).ok).toBe(false);
    expect(validateSourceWriteScope('新增学生林安', 'payments.create.prepare', {}, now).ok).toBe(false);
    expect(validateSourceWriteScope('只查询课程', 'scheduling.cancel.prepare', {}, now).ok).toBe(false);
    expect(validateSourceWriteScope('林安今天缴费1000元10次', 'payments.create.prepare', { amount: 1000, lessonCount: 10, paidAt: '2026-11-11T00:00:00+08:00' }, now).ok).toBe(true);
    expect(validateSourceWriteScope('林安今天缴费1000元10次', 'payments.create.prepare', { amount: 2000, lessonCount: 10 }, now).ok).toBe(false);
  });
  it('records only changed business rows, including a preference with teacherId as primary key', () => {
    const before = { Student: [{ id: 'a', teacherId: 't', name: '林安', grade: '' }], TeacherWorkspacePreference: [{ teacherId: 't', teachingRevision: 0 } as never] };
    const after = structuredClone(before); after.Student[0].grade = '高一'; after.TeacherWorkspacePreference = [{ teacherId: 't', teachingRevision: 1 } as never];
    expect(diffBusiness(before, after)).toEqual(expect.arrayContaining([expect.objectContaining({ table: 'Student', id: 'a' }), expect.objectContaining({ table: 'TeacherWorkspacePreference', id: 't' })]));
    expect(diffBusiness(before, before)).toEqual([]);
  });
  it('stores one content-free row per call and reports cumulative input plus output above the default threshold', async () => {
    const s = sink(); const call = { id: 'call-a', requestId: 'request', teacherId: 'teacher-secret', round: 1, inputTokens: 20000, cacheHitTokens: 15000, outputTokens: 1000, toolNames: ['students.list', '林安13800000000'] };
    await s.operations.logCall(call); expect(s.reports).toHaveLength(0);
    await s.operations.logCall({ ...call, id: 'call-b', round: 2, inputTokens: 10000 });
    expect(s.reports).toHaveLength(1); expect(s.calls.size).toBe(2);
    expect(JSON.stringify([...s.calls.values(), ...s.reports])).not.toMatch(/林安|13800000000|teacher-secret/);
    expect(s.push).not.toHaveBeenCalled();
    await s.operations.logCall(call); expect(s.calls.size).toBe(2);
  });
  it('uses configured thresholds and pushes only a fixed redacted payload when configured', async () => {
    expect(tokenThreshold({ AI_TURN_TOKEN_THRESHOLD: '12' })).toBe(12);
    expect(tokenThreshold({ AI_TURN_TOKEN_THRESHOLD: '-1' })).toBe(30000);
    const s = sink({ AI_ANOMALY_WEBHOOK_URL: 'https://support.invalid/hook' });
    for (const kind of ['write_failed', 'access_denied', 'timeout', 'teacher_report'] as const) await s.operations.report({ teacherId: 'private-teacher', requestId: 'private-request', kind });
    expect(s.push).toHaveBeenCalledTimes(4);
    expect(JSON.stringify(s.push.mock.calls)).not.toMatch(/private-teacher|private-request/);
    expect(s.reports.every(r => (r as { sourceType: string }).sourceType === 'ai_anomaly')).toBe(true);
  });
  it('keeps a durable support report when the optional webhook fails', async () => {
    const s = sink({ AI_ANOMALY_WEBHOOK_URL: 'https://support.invalid/hook' }); s.push.mockRejectedValue(new Error('contains private text'));
    expect(await s.operations.report({ teacherId: 't', requestId: 'r', kind: 'timeout' })).toMatchObject({ saved: true, summary: expect.stringContaining('外部推送失败') });
    expect(await sink().operations.report({teacherId:'t',requestId:'r',kind:'timeout'})).toMatchObject({summary:expect.stringContaining('尚未配置外部上报地址')});
    expect(s.db.userRequirement.update).toHaveBeenCalledWith(expect.objectContaining({ data: { contextSummary: 'AI异常已登记；可选URL推送失败' } }));
  });
  it('keeps unknown counters unknown and strips unapproved tool names', () => {
    expect(safeCallLog({ id: 'i', requestId: 'r', teacherId: 't', round: 1, inputTokens: null, cacheHitTokens: null, outputTokens: null, toolNames: ['students.get', 'private text'] })).toMatchObject({ inputTokens: null, cacheHitTokens: null, toolNames: ['students.get'] });
  });
  it('logs reservations, cache hits and observed tools for every model round, including an unsettled call', async () => {
    const onCall = vi.fn(async () => undefined);
    const service = { policy: vi.fn(), reserve: vi.fn(), settle: vi.fn(async () => ({ state: 'reported' })) };
    const bridge = createDshBudgetBridge({ service: service as never, teacherId: 't', sessionId: 's', executionId: 'e', requestId: 'r', policy: { model: 'm', version: 1, maxInputTokens: 50000, maxOutputTokens: 1000 }, onCall });
    await bridge.handle({ type: 'budget_reserve', sessionId: 's', executionId: 'e', callId: 1 });
    await bridge.handle({ type: 'budget_settle', sessionId: 's', executionId: 'e', callId: 1, usage: { promptTokens: 100, completionTokens: 20, cacheHitTokens: 80 } });
    await bridge.recordTool('students.list');
    expect(onCall).toHaveBeenLastCalledWith(expect.objectContaining({ requestId: 'r', round: 1, inputTokens: 100, cacheHitTokens: 80, outputTokens: 20, toolNames: ['students.list'] }));
    await bridge.handle({ type: 'budget_reserve', sessionId: 's', executionId: 'e', callId: 2 });
    expect(onCall).toHaveBeenLastCalledWith(expect.objectContaining({ round: 2, inputTokens: null }));
  });
  it('passes endpoint and model explicitly and supports namespaced free models with zero prices', () => {
    expect(createDshHostEnvironment({ runtimeRoot: '/tmp/runtime', sessionRoot: '/tmp/session', apiKey: 'test', baseUrl: 'https://openrouter.ai/api/v1', model: 'vendor/model:free' }, {})).toMatchObject({ OPENAI_BASE_URL: 'https://openrouter.ai/api/v1', DEEPSEEK_MODEL: 'vendor/model:free' });
    expect(validateBudgetPolicy({ model: 'vendor/model:free', teacherDailyTokens: 100000, platformDailyTokens: 100000, teacherDailyCostMicroCny: 1, platformDailyCostMicroCny: 1, maxInputTokens: 10000, maxOutputTokens: 1000, inputMicroCnyPerMillion: 0, outputMicroCnyPerMillion: 0 }).model).toBe('vendor/model:free');
  });
});
