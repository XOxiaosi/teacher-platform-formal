import { err, internalError, ok, validationError, type CommonError, type Result } from '@teacher-platform/contracts';
import type { ProviderUsageService } from '../../features/provider-usage/index.js';
import type { AiBudgetService } from '../../features/provider-usage/ai-budget-service.js';
import { chinaBudgetDay } from '../../features/provider-usage/ai-budget-policy.js';
import type { TeachingRuntimeDriver } from './runtime-driver.js';
import type { ToolDefinition, ToolRegistry } from '../../shared/tool-registry/types.js';

const USAGE_TOOL = 'teacher.usage.summary';
const BUDGET_TOOL = 'teacher.usage.budget';
const STATUS_TOOL = 'teacher.service.status';
const HELP_TOOL = 'teacher.help';
const MAX_RANGE_MS = 366 * 24 * 60 * 60 * 1000;
type RuntimeAvailability = TeachingRuntimeDriver['availability'] | 'unknown';

export interface TeacherServiceQueryDependencies {
  /** Shared-platform ProviderUsage service. Queries are always scoped by ToolContext.teacherId. */
  providerUsage: Pick<ProviderUsageService, 'summary'>;
  /** Shared-platform quota service; never use a teacher tenant client for this dependency. */
  budget?: Pick<AiBudgetService, 'snapshot'>;
  /** A status-only adapter. Do not return provider configuration, credentials, or raw errors. */
  runtimeAvailability?: () => RuntimeAvailability | Promise<RuntimeAvailability>;
  now?: () => Date | Promise<Date>;
}

const HELP: Record<string, string> = {
  account: '账号与工作空间：当前助手只访问已登录老师自己的资料。账号邀请、停用或恢复问题，请联系平台管理员；不要在反馈中发送密码、验证码或密钥。',
  wechat: '微信连接：从工作空间的微信连接入口查看当前连接状态，并按页面提示扫码、确认或重新连接。连接状态与消息收发状态可能不同；如果任务未回读结果，请先在任务记录中核对，不要重复提交会产生写入的操作。',
  quota: 'AI 额度：查看“我的额度”了解已配置的每日上限、当前占用、可用额度和恢复时间。占用中可能包含尚待核对的调用；额度未配置或用量未知时，平台不会把它显示为无限或零成本。已保存资料仍可查看和人工维护。',
  save: '保存失败：先查看页面显示的保存状态，再重新读取资料确认是否已经保存。若版本已更新，请核对最新内容后再编辑；不要因为没有收到成功提示就重复提交同一项写入。',
  records: '资料核对：通过学生资料、教学记录和课时流水查看当前保存结果及来源。发现不一致时，先核对记录编号、来源和时间；助手不能用教学偏好替代正式学生事实或账本。',
  privacy: '隐私与反馈：反馈只包含你明确输入的说明；截图或片段由你选择后再附加。不要粘贴无关学生资料、完整聊天或原始材料。隐私请求与处理状态可从工作空间的隐私入口查看。',
};

const definitions: readonly ToolDefinition[] = [
  { name: USAGE_TOOL, description: '查询当前老师的 AI 用量统计。未提供时间时按北京时间查询今天；统计标明已报告、估算和未知用量，结果不是供应商账单金额。',
    sideEffect: 'read', parameters: { type: 'object', additionalProperties: false, properties: {
      from: { type: 'string', description: '起始 ISO 时间；与 to 同时提供，最长 366 天' },
      to: { type: 'string', description: '结束 ISO 时间；与 from 同时提供，最长 366 天' },
    } } },
  { name: BUDGET_TOOL, description: '查询当前老师自己的 AI 权益、今日额度占用、剩余额度和恢复时间；额度未配置或服务暂不可用时明确返回未知。',
    sideEffect: 'read', parameters: { type: 'object', additionalProperties: false, properties: {} } },
  { name: STATUS_TOOL, description: '查询教学 AI 服务的公开状态与额度配置状态；不返回模型密钥、供应商凭据或内部错误详情。',
    sideEffect: 'read', parameters: { type: 'object', additionalProperties: false, properties: {} } },
  { name: HELP_TOOL, description: '查询账号、微信连接、额度、保存失败、教学资料核对或隐私反馈的使用说明。',
    sideEffect: 'read', parameters: { type: 'object', additionalProperties: false, properties: {
      topic: { type: 'string', enum: ['account', 'wechat', 'quota', 'save', 'records', 'privacy'] },
    } } },
];

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validTeacherId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function register(registry: ToolRegistry, definition: ToolDefinition, handler: Parameters<ToolRegistry['register']>[1]) {
  const result = registry.register(definition, handler);
  if (!result.ok) throw new Error(`无法注册 ${definition.name}：${result.error.message}`);
}

function parseDate(value: unknown): Date | undefined {
  if (typeof value !== 'string' || value.trim() === '' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return undefined;
  const result = new Date(value);
  return Number.isFinite(result.getTime()) ? result : undefined;
}

function defaultChinaDayRange(now: Date): { from: Date; to: Date } {
  const { day, resetsAt } = chinaBudgetDay(now);
  return { from: new Date(`${day}T00:00:00.000+08:00`), to: new Date(resetsAt) };
}

function assertArgs(args: unknown, allowedKeys: readonly string[]): Result<Record<string, unknown>, CommonError> {
  if (!isObject(args) || Object.keys(args).some(key => !allowedKeys.includes(key))) {
    return err(validationError('查询参数无效，不支持指定账号或凭据', 'arguments'));
  }
  return ok(args);
}

function publicRuntimeAvailability(value: unknown): RuntimeAvailability {
  return value === 'ready' || value === 'unavailable' || value === 'test' ? value : 'unknown';
}

function displayRuntimeAvailability(value: RuntimeAvailability): 'available' | 'unavailable' | 'test_only' | 'unknown' {
  if (value === 'ready') return 'available';
  if (value === 'test') return 'test_only';
  return value;
}

/** Register read-only helper tools backed only by the existing usage, budget, and status ports. */
export function registerTeacherServiceQueryTools(
  registry: ToolRegistry,
  dependencies: TeacherServiceQueryDependencies,
): void {
  register(registry, definitions[0]!, async (args, context) => {
    if (!validTeacherId(context.teacherId)) return err(validationError('缺少当前老师身份', 'teacherId'));
    const parsed = assertArgs(args, ['from', 'to']);
    if (!parsed.ok) return parsed;
    const hasFrom = Object.hasOwn(parsed.value, 'from');
    const hasTo = Object.hasOwn(parsed.value, 'to');
    if (hasFrom !== hasTo) return err(validationError('from 和 to 必须同时提供', 'query'));
    try {
      if (!hasFrom && !dependencies.now) return err(internalError('当前时间暂时无法核实，请稍后重试'));
      const range = hasFrom
        ? { from: parseDate(parsed.value.from), to: parseDate(parsed.value.to) }
        : defaultChinaDayRange(await dependencies.now!());
      if (!range.from || !range.to || range.from >= range.to || range.to.getTime() - range.from.getTime() > MAX_RANGE_MS) {
        return err(validationError('时间范围无效；须为 ISO 时间、from < to 且不超过 366 天', 'query'));
      }
      const summary = await dependencies.providerUsage.summary(context.teacherId, range.from, range.to);
      return ok({ summary, cost: { status: 'unknown', amountMicroCny: null },
        note: 'ProviderUsage 用于呈现 token 用量质量；费用金额未在此统计中核实。' });
    } catch {
      return err(internalError('用量统计暂时无法读取；费用金额未知，请稍后重试'));
    }
  });

  register(registry, definitions[1]!, async (args, context) => {
    if (!validTeacherId(context.teacherId)) return err(validationError('缺少当前老师身份', 'teacherId'));
    const parsed = assertArgs(args, []);
    if (!parsed.ok) return parsed;
    if (!dependencies.budget) return ok({ status: 'unknown', configured: null, message: '当前无法读取额度；额度与剩余量未知。' });
    try {
      const snapshot = await dependencies.budget.snapshot(context.teacherId);
      if (!snapshot.configured) return ok({ status: 'not_configured', configured: false, day: snapshot.day,
        resetsAt: snapshot.resetsAt, tokenLimit: null, costLimitMicroCny: null, remainingTokens: null,
        remainingCostMicroCny: null, message: '额度尚未配置，当前可用额度未知；不会按无限额度处理。' });
      return ok({ status: snapshot.reconciliationRequired ? 'reconciliation_required' : 'known',
        ...snapshot,
        note: '今日占用含已报告用量或尚待核对的预占；未核实的金额不会视为零。' });
    } catch {
      return ok({ status: 'unknown', configured: null, message: '当前无法读取额度；额度与剩余量未知。' });
    }
  });

  register(registry, definitions[2]!, async (args, context) => {
    if (!validTeacherId(context.teacherId)) return err(validationError('缺少当前老师身份', 'teacherId'));
    const parsed = assertArgs(args, []);
    if (!parsed.ok) return parsed;
    let runtime: RuntimeAvailability = 'unknown';
    try { runtime = publicRuntimeAvailability(await dependencies.runtimeAvailability?.()); } catch { /* keep unknown */ }
    let budget: { status: 'configured' | 'daily_limit_reached' | 'reconciliation_required' | 'not_configured' | 'unknown' } = { status: 'unknown' };
    if (dependencies.budget) {
      try {
        const snapshot = await dependencies.budget.snapshot(context.teacherId);
        budget = !snapshot.configured ? { status: 'not_configured' }
          : snapshot.reconciliationRequired ? { status: 'reconciliation_required' }
          : snapshot.remainingTokens <= 0 || snapshot.remainingCostMicroCny <= 0 ? { status: 'daily_limit_reached' }
          : { status: 'configured' };
      }
      catch { /* keep unknown */ }
    }
    const teachingAi = displayRuntimeAvailability(runtime);
    const newCalls = teachingAi === 'unavailable' || teachingAi === 'test_only' || budget.status === 'not_configured'
      || budget.status === 'daily_limit_reached' || budget.status === 'reconciliation_required' ? 'paused'
      : teachingAi === 'available' && budget.status === 'configured' ? 'available' : 'unknown';
    return ok({ teachingAi, quota: budget, newCalls,
      message: newCalls === 'available'
        ? '教学 AI 与额度配置当前可用；单次请求仍可能因额度或服务状态变化而无法执行。'
        : newCalls === 'paused' ? '教学 AI 暂停新的调用；已保存资料仍可查看。'
        : '服务状态暂不能完整核实；请以本次调用结果和额度页显示为准。' });
  });

  register(registry, definitions[3]!, async (args, _context) => {
    const parsed = assertArgs(args, ['topic']);
    if (!parsed.ok) return parsed;
    const topic = parsed.value.topic;
    if (topic !== undefined && (typeof topic !== 'string' || !Object.hasOwn(HELP, topic))) {
      return err(validationError('帮助主题无效', 'topic'));
    }
    return ok(topic ? { topic, content: HELP[topic] } : { topics: Object.keys(HELP).map(key => ({ topic: key, content: HELP[key] })) });
  });
}

export const TEACHER_SERVICE_QUERY_TOOL_NAMES = [USAGE_TOOL, BUDGET_TOOL, STATUS_TOOL, HELP_TOOL] as const;
