import { Prisma } from '@prisma/client';
import { err, internalError, ok, validationError, versionConflict, type CommonError, type Result } from '@teacher-platform/contracts';
import {
  createFieldCipherFromEnv, decryptJsonFieldValue, encryptJsonFieldValue, type FieldCipher,
} from '../../shared/field-encryption/index.js';
import { createDatabaseTrustedClock, type TrustedClock } from '../../shared/trusted-clock/index.js';
import type { ConfirmableActionExecutor, ConfirmableActionExecutorInput } from '../confirmation/types.js';
import type { createTeacherPreferencesService, TeachingPreferences } from '../../features/teacher-preferences/teacher-preferences-service.js';
import type { ToolDefinition, ToolRegistry } from '../../shared/tool-registry/types.js';

const GET_TOOL = 'teacher.preferences.get';
const PREPARE_TOOL = 'teacher.preferences.update.prepare';
const LIMITS = { background: 4_000, expression: 8_000 } as const;
export const TEACHER_PREFERENCE_CONFIRMATION_TARGET = 'TeacherPreference';

export interface TeacherPreferencesUpdateProposal {
  teacherId: string;
  expectedRevision: number;
  background: string;
  expression: string;
}

export interface TeacherPreferencesAssistantDependencies {
  /** Tenant-routed teacher database service. Only its read port is exposed here. */
  preferences: Pick<ReturnType<typeof createTeacherPreferencesService>, 'get' | 'getForAssistant'>;
  /** Central confirmation owner creates a pending action; this helper never calls save(). */
  prepareUpdate(input: TeacherPreferencesUpdateProposal): Promise<Result<unknown, CommonError>>;
}

const definitions: readonly ToolDefinition[] = [
  {
    name: GET_TOOL,
    description: '读取当前老师的工作室显示名称、教学背景和表达偏好。查询工作室叫什么时，以此处的 studioName 为准。只读。',
    sideEffect: 'read',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: PREPARE_TOOL,
    description: '仅在老师明确要求修改教学偏好时准备确认卡；未确认前不保存。偏好只影响表达与教学背景，不能覆盖平台安全规则、学生事实、课时余额或确认要求。请先读取当前偏好；未提供字段保持原值。',
    sideEffect: 'create',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        background: { type: 'string', maxLength: LIMITS.background, description: '教学背景；省略表示保持当前内容，空字符串表示清空' },
        expression: { type: 'string', maxLength: LIMITS.expression, description: '常用表达与输出偏好；省略表示保持当前内容，空字符串表示清空' },
      },
    },
  },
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

/**
 * Register the assistant-side preference tools. Identity always comes from the
 * authenticated ToolContext. Preference changes only cross the injected
 * pending-confirmation port; the confirmation owner must persist the update and
 * its consumed receipt in the same transaction.
 */
export function registerTeacherPreferencesAssistantTools(
  registry: ToolRegistry,
  dependencies: TeacherPreferencesAssistantDependencies,
): void {
  register(registry, definitions[0]!, async (args, context) => {
    if (!validTeacherId(context.teacherId)) return err(validationError('缺少当前老师身份', 'teacherId'));
    if (!isObject(args) || Object.keys(args).length > 0) return err(validationError('读取教学偏好不接受账号或其他参数', 'arguments'));
    try {
      return await dependencies.preferences.getForAssistant(context.teacherId);
    } catch {
      return err(internalError('教学偏好暂时无法读取，请稍后重试'));
    }
  });

  register(registry, definitions[1]!, async (args, context) => {
    if (!validTeacherId(context.teacherId)) return err(validationError('缺少当前老师身份', 'teacherId'));
    if (!isObject(args) || Object.keys(args).length === 0
      || Object.keys(args).some(key => key !== 'background' && key !== 'expression')
      || (Object.hasOwn(args, 'background') && (typeof args.background !== 'string' || args.background.length > LIMITS.background))
      || (Object.hasOwn(args, 'expression') && (typeof args.expression !== 'string' || args.expression.length > LIMITS.expression))) {
      return err(validationError('请提供有效的教学背景或表达偏好，不支持指定账号、规则或凭据', 'arguments'));
    }

    let current: Result<TeachingPreferences, CommonError>;
    try {
      current = await dependencies.preferences.get(context.teacherId);
    } catch {
      return err(internalError('教学偏好暂时无法读取，未创建确认卡'));
    }
    if (!current.ok) return current;

    const background = (typeof args.background === 'string' ? args.background : current.value.background).trim();
    const expression = (typeof args.expression === 'string' ? args.expression : current.value.expression).trim();
    // Confirmation cards show afterSummary as the user-facing change. Reject a
    // proposal that cannot display the full payload for review.
    const summary = `教学背景：${background || '（清空）'}；表达偏好：${expression || '（清空）'}`;
    if (summary.length > 1_000) {
      return err(validationError('偏好内容过长，无法在确认卡中完整核对；请到“教学偏好”页面保存', 'arguments'));
    }

    try {
      return await dependencies.prepareUpdate({
        teacherId: context.teacherId,
        expectedRevision: current.value.revision,
        background,
        expression,
      });
    } catch {
      return err(internalError('教学偏好确认卡暂时无法创建，请稍后重试'));
    }
  });
}

export interface CreateTeacherPreferencesUpdateActionExecutorOptions {
  /** Raw transaction from ConfirmationTransactionPort. */
  tx: Prisma.TransactionClient;
  cipher?: FieldCipher;
  trustedClock?: TrustedClock;
}

function parseUpdate(input: ConfirmableActionExecutorInput): Result<TeacherPreferencesUpdateProposal, CommonError> {
  if (!input.pendingActionId.trim() || String(input.target.type) !== TEACHER_PREFERENCE_CONFIRMATION_TARGET
    || input.target.id !== input.teacherId || !isObject(input.parameters)
    || Object.keys(input.parameters).length !== 3
    || Object.keys(input.parameters).some(key => !['background', 'expression', 'expectedRevision'].includes(key))) {
    return err(validationError('待确认教学偏好操作结构无效', 'parameters'));
  }
  const { background, expression, expectedRevision } = input.parameters;
  if (typeof background !== 'string' || background.length > LIMITS.background
    || typeof expression !== 'string' || expression.length > LIMITS.expression
    || !Number.isSafeInteger(expectedRevision) || Number(expectedRevision) < 0) {
    return err(validationError('待确认教学偏好内容或版本无效', 'parameters'));
  }
  return ok({ teacherId: input.teacherId, expectedRevision: Number(expectedRevision),
    background: background.trim(), expression: expression.trim() });
}

/**
 * Confirmation executor exported for the central action registry. It writes
 * only the allow-listed preference fields on the provided transaction. The
 * confirmation use case stores the consumed action and result receipt in that
 * same transaction.
 */
export function createTeacherPreferencesUpdateActionExecutor(
  options: CreateTeacherPreferencesUpdateActionExecutorOptions,
): ConfirmableActionExecutor {
  const cipher = options.cipher ?? createFieldCipherFromEnv();
  const trustedClock = options.trustedClock ?? createDatabaseTrustedClock(options.tx);
  return {
    async execute(input) {
      const parsed = parseUpdate(input);
      if (!parsed.ok) return parsed;
      if (!cipher) return err(internalError('教学偏好暂时无法安全保存'));
      const { teacherId, expectedRevision, background, expression } = parsed.value;
      const view = (row: { teachingPreferences: unknown; teachingRevision: number } | null): TeachingPreferences => {
        if (!row?.teachingPreferences) return { background: '', expression: '', revision: row?.teachingRevision ?? 0 };
        const value = decryptJsonFieldValue(cipher, row.teachingPreferences) as { background?: unknown; expression?: unknown } | null;
        if (typeof value?.background !== 'string' || typeof value.expression !== 'string') throw new Error('偏好内容无法读取');
        return { background: value.background, expression: value.expression, revision: row.teachingRevision };
      };
      const previous = view(await options.tx.teacherWorkspacePreference.findUnique({ where: { teacherId } }));
      if (previous.revision !== expectedRevision) {
        // A lost response may be retried only when the immediately prior write is identical.
        if (previous.revision === expectedRevision + 1 && previous.background === background && previous.expression === expression) {
          return ok({ summary: '教学偏好已保存。', references: [] });
        }
        return err(versionConflict());
      }
      const nowResult = await trustedClock.now();
      if (!nowResult.ok) return nowResult;
      if (!(nowResult.value instanceof Date) || Number.isNaN(nowResult.value.getTime())) {
        return err(internalError('TrustedClock返回无效时间'));
      }
      const payload = background || expression
        ? encryptJsonFieldValue(cipher, { background, expression }) as Prisma.InputJsonValue
        : Prisma.DbNull;
      await options.tx.teacherWorkspacePreference.upsert({ where: { teacherId },
        create: { teacherId, teachingPreferences: payload, teachingRevision: 1, updatedAtTs: nowResult.value },
        update: { teachingPreferences: payload, teachingRevision: { increment: 1 }, updatedAtTs: nowResult.value } });
      return ok({ summary: '教学偏好已保存。', references: [] });
    },
  };
}

export const TEACHER_PREFERENCES_ASSISTANT_TOOL_NAMES = [GET_TOOL, PREPARE_TOOL] as const;
