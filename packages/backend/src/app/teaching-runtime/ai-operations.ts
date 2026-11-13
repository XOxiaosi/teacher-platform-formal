import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { TEACHING_CAPABILITIES } from './teaching-capabilities.js';

export type AnomalyKind = 'token_threshold' | 'write_failed' | 'access_denied' | 'timeout' | 'runtime_failed' | 'teacher_report';
const kinds: readonly string[] = ['token_threshold', 'write_failed', 'access_denied', 'timeout', 'runtime_failed', 'teacher_report'];
const toolNames = new Set(TEACHING_CAPABILITIES.map(t => t.name));
export const teacherHash = (id: string) => createHash('sha256').update(`ai-operations:${id}`).digest('hex');
export const opaqueId = (id: string) => createHash('sha256').update(id).digest('hex');
export interface ModelCallLog { id: string; requestId: string; teacherId: string; round: number;
  inputTokens: number | null; cacheHitTokens: number | null; outputTokens: number | null; toolNames: string[] }
export function safeCallLog(call: ModelCallLog) {
  const count = (n: number | null) => n !== null && Number.isSafeInteger(n) && n >= 0 ? n : null;
  return { id: opaqueId(call.id), requestId: opaqueId(call.requestId), teacherHash: teacherHash(call.teacherId), round: call.round,
    inputTokens: count(call.inputTokens), cacheHitTokens: count(call.cacheHitTokens), outputTokens: count(call.outputTokens),
    toolNames: [...new Set(call.toolNames.filter(t => toolNames.has(t)))].sort() };
}
export function tokenThreshold(env: NodeJS.ProcessEnv = process.env) {
  const n = Number(env.AI_TURN_TOKEN_THRESHOLD ?? 30000);
  return Number.isSafeInteger(n) && n > 0 ? n : 30000;
}
export function createAiOperations(db: PrismaClient, env: NodeJS.ProcessEnv = process.env, push: typeof fetch = fetch) {
  async function report(input: { teacherId: string; requestId: string; kind: AnomalyKind; toolName?: string }) {
    if (!kinds.includes(input.kind)) throw new Error('INVALID_ANOMALY_KIND');
    // Build from an allowlist; never accept a model summary, source text, or exception message.
    const payload = { kind: input.kind, requestId: opaqueId(input.requestId), teacherHash: teacherHash(input.teacherId),
      ...(input.toolName && toolNames.has(input.toolName) ? { toolName: input.toolName } : {}) };
    const id = `ai-anomaly-${opaqueId(JSON.stringify(payload))}`;
    const clock = await createDatabaseTrustedClock(db).now();
    if (!clock.ok) throw new Error('数据库可信时间不可用');
    const saved = await db.userRequirement.upsert({ where: { id }, create: { id,
      sourceType: 'ai_anomaly', category: 'bug', verbatimQuote: JSON.stringify(payload),
      contextSummary: 'AI异常上报（不含学生信息或教师原话）', occurredAtTs: clock.value, priority: 'high' }, update: {} });
    let summary = '异常已登记在平台；尚未配置外部上报地址，未附带姓名、电话或原话';
    if (env.AI_ANOMALY_WEBHOOK_URL) {
      try {
        const response = await push(env.AI_ANOMALY_WEBHOOK_URL, { method: 'POST', redirect: 'error',
          headers: { 'content-type': 'application/json', 'idempotency-key': id }, body: JSON.stringify({ id, ...payload }), signal: AbortSignal.timeout(5000) });
        if (!response.ok) throw new Error('WEBHOOK_FAILED');
        summary = '异常已登记并推送至配置的地址，未附带姓名、电话或原话';
      } catch {
        await db.userRequirement.update({ where: { id }, data: { contextSummary: 'AI异常已登记；可选URL推送失败' } });
        summary = '异常已登记在平台，但外部推送失败；未附带姓名、电话或原话';
      }
    }
    return { reportId: saved.id, saved: true, summary };
  }
  async function logCall(call: ModelCallLog) {
    const safe = safeCallLog(call);
    await db.aiModelCall.upsert({ where: { id: safe.id }, create: safe, update: safe });
    const total = await db.aiModelCall.aggregate({ where: { requestId: safe.requestId, teacherHash: safe.teacherHash },
      _sum: { inputTokens: true, outputTokens: true } });
    if ((total._sum.inputTokens ?? 0) + (total._sum.outputTokens ?? 0) > tokenThreshold(env)) {
      await report({ teacherId: call.teacherId, requestId: call.requestId, kind: 'token_threshold' });
    }
  }
  return { report, logCall };
}
