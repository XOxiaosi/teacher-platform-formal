import { Router } from 'express';
import type { RequestHandler, Response } from 'express';
import type { PrismaClient } from '@prisma/client';
import { notFound, validationError, type CommonError } from '@teacher-platform/contracts';
import type { AdminAuthService } from './admin-auth-service.js';
import { createRequireAdmin, createRequireAdminRole, type AdminRequest } from '../../shared/http-admin-auth/index.js';
import type { LoginLockoutConfig } from '../../shared/login-lockout/index.js';
import { createAdminAuthRouter } from './admin-auth.routes.js';
import { createAdminIdentitiesRouter } from './admin-identities.routes.js';
import type { RateLimiter } from '../../shared/rate-limit/index.js';
import { findTeacherListItem, getTeacherOverview, listTeachers, type OverviewError } from './teacher-overview.js';
import { getInteractionStats } from './interactions.js';
import { defaultBackupRoot } from './admin-health.js';
import { isSafeRestoreTarget, resolveLatestDumpForDatabase } from './admin-actions.js';
import { registerAdminIdentityRoutes } from './admin-identity.routes.js';
import { createAdminSupportFeedbackRouter } from './admin-support-feedback.routes.js';
import type { AdminSupportFeedbackService } from './admin-support-feedback.routes.js';
import { createAdminJobStore, runSpawnJob } from './admin-jobs.js';
import { recordAdminActionDb, type AdminAuditInput } from './audit.js';
import { createAdminReportsRouter } from './admin-reports.routes.js';
import type { AdminUsageSummaryProjector } from './admin-usage-summary.js';
import {
  getFeedbackBoardDetail,
  listFeedbackBoard,
  updateFeedbackBoard,
  feedbackActionForChanges,
  type UpdateFeedbackBoardChanges,
} from './feedback-board.js';
import type { DatabaseClientPool } from '../../shared/database-pool/index.js';
import type { Logger } from '../../shared/logger/index.js';

/**
 * 后台管理路由（P7 渠道线 A2/A3/A4/A5）。
 *
 * 设计依据：reports/architecture/p7-admin-panel-design.md §3.2/§6/§2.1/§2.2/§2.3/§4/§5
 * + QA5（t84 验收）四项：restore 目标复用 ops assertSafeRestoreDatabaseName 语义（镜像+跨通道测试锁定）、
 * 契约错误码（jobId 不存在 404 / 缺 confirm 400 / 轮询终态 {status,result?,error?}）、阶段一审计=结构化日志
 * 扩展字段、写/备份/恢复类动作后端强制 ?confirm=1（前端弹窗由 A5fe，后端校验不可省）。
 * - 独立前缀 /api/v1/admin/*，独立 cookie adminToken（与教师 sessionToken 完全分离）
 * - 登录走 P1 登录锁定（createLoginLockoutMiddleware：主键含 IP 维度 login:ip:email + email 全局键，
 *   R7 gate 纪律）；5 次失败 → 429 + Retry-After + RATE_LIMITED
 * - 生产强制 Secure（与教师 cookie 同属性集，独立名字）
 * - 教师总览：GET /teachers（共享库分页，禁 N×M）+ GET /teachers/:id（详情 + 懒加载聚合，
 *   5s 超时 degraded；库未就绪 503 DATABASE_NOT_READY 与 db-routing 语义一致）
 * - 管理动作：POST /teachers（可选 ?provision=1 → db-provision 后台任务）、PATCH /teachers/:id/status
 *   （软停用/启用）、POST /backup（?confirm=1 + 后台任务 + /backup/status 轮询）、POST /restore
 *   （演练目标 + ?confirm=1 + 后台任务）
 * - A6：动作审计除结构化日志外追加 AdminAuditLog 表落库（旁路，失败不阻断）；反馈看板
 *   GET /feedback/summary（UserRequirement 共享库聚合，只读）
 */

function statusFromAdminError(error: CommonError): number {
  if (error.code === 'PERMISSION_DENIED') return 401;
  if (error.code === 'VALIDATION_ERROR') return 400;
  if (error.code === 'NOT_FOUND') return 404;
  if (error.code === 'ALREADY_CONSUMED' || error.code === 'VERSION_CONFLICT') return 409;
  return 500;
}

function sendAdminError(res: Response, error: CommonError): void {
  res.status(statusFromAdminError(error)).json({ ok: false, error });
}

function readStringBody(body: unknown, key: string): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const value = (body as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : undefined;
}

export interface AdminRouterOptions {
  authService: AdminAuthService;
  /** 登录失败锁定限流器（P1 复用）；缺省不启用锁定 */
  loginLimiter?: RateLimiter;
  /** 锁定配置（测试可注入小阈值；缺省读 env LOGIN_FAIL_LIMIT/LOGIN_LOCKOUT_MS/LOGIN_EMAIL_GLOBAL_LIMIT） */
  loginLockoutConfig?: LoginLockoutConfig;
  /** 共享库 client（TeacherRegistry 读 + 健康检查 $queryRaw，教师总览/看板 + A6 审计表/反馈聚合 + 平台用量） */
  registryPrisma: Pick<PrismaClient, 'teacherRegistry' | 'teacherInvitation' | 'sessionStore' | '$transaction' | '$queryRaw' | 'adminAuditLog' | 'userRequirement' | 'userRequirementReply' | 'providerUsage' | 'aiBudgetReservation'>
    & Partial<Pick<PrismaClient, 'aiBudgetSettings'>>;
  /** 完整共享库仅用于管理员账号引导与邀请；旧路由测试可不提供。 */
  identityPrisma?: PrismaClient;
  /** 教师库连接池（详情懒加载聚合；列表不触达） */
  pool: DatabaseClientPool;
  /** 单库聚合超时（ms），默认 5000 */
  aggregationTimeoutMs?: number;
  /** 结构化日志（审计：admin action 事件；缺省静默） */
  logger?: Logger;
  /** 备份根目录（测试注入；缺省 env BACKUP_ROOT > 平台默认） */
  backupRoot?: string;
  /** T-014 默认不暴露任何可进入教师业务内容/导出/恢复的旧管理能力；仅旧专项测试显式开启。 */
  legacyOperationsEnabled?: boolean;
  /** Feature routers and projections are supplied by the application composition root. */
  createUsageCostReportRouter?: (requireAdmin: RequestHandler) => Router;
  createAdminBudgetRouter?: (auth: { requireAdmin: RequestHandler; requireOwner: RequestHandler }) => Router;
  summarizeUsageRows?: AdminUsageSummaryProjector;
  supportFeedbackService?: AdminSupportFeedbackService;
}

/** 库未就绪 503（与 db-routing 语义一致：DATABASE_NOT_READY）。 */
function sendDbNotReady(res: Response, error: OverviewError): void {
  res.status(503).json({ ok: false, error });
}

/** OverviewError 统一出口：DATABASE_NOT_READY → 503；其余走通用信封。 */
function sendOverviewError(res: Response, error: OverviewError): void {
  if (error.code === 'DATABASE_NOT_READY') {
    sendDbNotReady(res, error);
    return;
  }
  sendAdminError(res, error);
}

export function createAdminRouter(options: AdminRouterOptions): Router {
  const router = Router();
  const requireAdmin = createRequireAdmin(options.authService);
  const requireOwner = createRequireAdminRole(options.authService, ['platform_owner']);
  const logger = options.logger;
  const backupRoot = options.backupRoot ?? defaultBackupRoot();
  const jobs = createAdminJobStore();
  const spawnCwd = process.cwd(); // 运行于 monorepo 树内（npm -w 自动上溯到仓库根）
  const legacyUnavailable: RequestHandler = (_req, res, next) => {
    if (!options.legacyOperationsEnabled) {
      res.status(404).json({ ok: false, error: notFound('资源不存在') });
      return;
    }
    next();
  };

  /**
   * A6 审计旁路：结构化日志 + AdminAuditLog 表落库（await 但失败吞掉，不阻断主动作）。
   * IP 取自 Express req.ip；动作成功/失败统一走这里（失败 action 追加 .failed）。
   */
  const audit = async (req: AdminRequest, input: AdminAuditInput): Promise<void> => {
    await recordAdminActionDb(options.registryPrisma, logger, { ...input, ip: req.ip });
  };

  router.use(createAdminAuthRouter({
    authService: options.authService,
    ...(options.loginLimiter ? { loginLimiter: options.loginLimiter } : {}),
    ...(options.loginLockoutConfig ? { loginLockoutConfig: options.loginLockoutConfig } : {}),
    ...(options.identityPrisma ? { identityPrisma: options.identityPrisma } : {}),
  }));
  registerAdminIdentityRoutes({ router, requireAdmin, requireOwner, registryPrisma: options.registryPrisma, audit });
  if (options.identityPrisma) router.use(createAdminIdentitiesRouter(options.identityPrisma, requireOwner));
  router.use(createAdminReportsRouter({
    registryPrisma: options.registryPrisma,
    pool: options.pool,
    requireAdmin,
    ...(options.createUsageCostReportRouter ? { createUsageCostReportRouter: options.createUsageCostReportRouter } : {}),
    ...(options.summarizeUsageRows ? { summarizeUsageRows: options.summarizeUsageRows } : {}),
    legacyFeedbackSummaryEnabled: options.legacyOperationsEnabled === true,
  }));
  if (options.createAdminBudgetRouter) {
    router.use(options.createAdminBudgetRouter({ requireAdmin, requireOwner }));
  }
  if (options.legacyOperationsEnabled !== true && options.supportFeedbackService) {
    router.use(createAdminSupportFeedbackRouter({ service: options.supportFeedbackService, requireAdmin }));
  }

  // GET /api/v1/admin/teachers → 共享库分页列表（不含 passwordHash；禁 N×M 聚合）
  router.get('/teachers', requireAdmin, async (req, res) => {
    const result = await listTeachers(options.registryPrisma, {
      page: req.query.page,
      pageSize: req.query.pageSize,
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
    });
    if (!result.ok) {
      sendAdminError(res, result.error);
      return;
    }
    // 与教师端列表一致：{items, total}（分页参数在请求侧）
    res.status(200).json({ ok: true, data: result.value });
  });

  // Formal account management reads registry metadata only, never teacher content.
  router.get('/teachers/:id', requireAdmin, async (req, res) => {
    if (!options.legacyOperationsEnabled) {
      const result = await findTeacherListItem(options.registryPrisma, String(req.params.id));
      if (!result.ok) { sendOverviewError(res, result.error); return; }
      res.status(200).json({ ok: true, data: {
        teacher: result.value, aggregates: null, degraded: false, degradedReason: null,
        capabilities: { businessMetrics: false, backup: false, restore: false },
      } });
      return;
    }
    const result = await getTeacherOverview(options.registryPrisma, options.pool, {
      teacherId: String(req.params.id),
      timeoutMs: options.aggregationTimeoutMs,
    });
    if (!result.ok) {
      if (result.error.code === 'DATABASE_NOT_READY') {
        sendDbNotReady(res, result.error);
        return;
      }
      sendAdminError(res, result.error);
      return;
    }
    res.status(200).json({ ok: true, data: result.value });
  });

  // GET /api/v1/admin/interactions?teacherId=&from=&to= → AgentExecution 统计（单教师库，5s 超时 degraded）
  router.get('/interactions', legacyUnavailable, requireAdmin, async (req, res) => {
    const teacherId = typeof req.query.teacherId === 'string' ? req.query.teacherId : undefined;
    if (!teacherId || teacherId.trim() === '') {
      sendAdminError(res, validationError('缺少 teacherId', 'teacherId'));
      return;
    }
    const result = await getInteractionStats(options.registryPrisma, options.pool, {
      teacherId,
      from: typeof req.query.from === 'string' ? req.query.from : undefined,
      to: typeof req.query.to === 'string' ? req.query.to : undefined,
      timeoutMs: options.aggregationTimeoutMs,
    });
    if (!result.ok) {
      if (result.error.code === 'DATABASE_NOT_READY') {
        sendDbNotReady(res, result.error);
        return;
      }
      sendAdminError(res, result.error);
      return;
    }
    res.status(200).json({ ok: true, data: result.value });
  });

  // GET /api/v1/admin/feedback?page=&pageSize=&status=&category=&priority= → 看板列表
  // （分页 + 三过滤；admin 全量可见，无 owner 隔离；orderBy occurredAtTs 降序）
  router.get('/feedback', legacyUnavailable, requireAdmin, async (req, res) => {
    const result = await listFeedbackBoard(options.registryPrisma, {
      page: req.query.page,
      pageSize: req.query.pageSize,
      status: typeof req.query.status === 'string' && req.query.status !== '' ? req.query.status : undefined,
      category: typeof req.query.category === 'string' && req.query.category !== '' ? req.query.category : undefined,
      priority: typeof req.query.priority === 'string' && req.query.priority !== '' ? req.query.priority : undefined,
    });
    if (!result.ok) {
      sendOverviewError(res, result.error);
      return;
    }
    res.status(200).json({ ok: true, data: result.value });
  });

  // GET /api/v1/admin/feedback/:id → 看板详情（全字段；404 防探测）
  router.get('/feedback/:id', legacyUnavailable, requireAdmin, async (req, res) => {
    const result = await getFeedbackBoardDetail(options.registryPrisma, String(req.params.id));
    if (!result.ok) {
      sendOverviewError(res, result.error);
      return;
    }
    res.status(200).json({ ok: true, data: result.value });
  });

  // PATCH /api/v1/admin/feedback/:id → 管理动作：评估/排期/关联（updateRequirement 状态流转）
  // 请求体 {expectedUpdatedAt, changes:{status?,priority?,category?,linkedDesignDoc?,linkedTaskId?,linkedCommitSha?,...}}
  // 乐观锁 expectedUpdatedAt（复用 edit 模式）；写路径审计 feedback.*（triage/schedule/complete/link/...）
  router.patch('/feedback/:id', legacyUnavailable, requireAdmin, async (req: AdminRequest, res) => {
    const actor = req.admin?.email ?? 'unknown';
    const requirementId = String(req.params.id);
    const expectedUpdatedAt = readStringBody(req.body, 'expectedUpdatedAt');
    const rawChanges = (req.body as Record<string, unknown> | null | undefined)?.changes;
    if (expectedUpdatedAt === undefined || typeof rawChanges !== 'object' || rawChanges === null || Array.isArray(rawChanges)) {
      await audit(req, {
        actor,
        action: 'feedback.update',
        objectType: 'feedback',
        objectId: requirementId,
        error: validationError('请求体必须包含 expectedUpdatedAt 和 changes 对象', 'body'),
      });
      sendAdminError(res, validationError('请求体必须包含 expectedUpdatedAt 和 changes 对象', 'body'));
      return;
    }
    // 只透传白名单字段（verbatimQuote 天然不可改：changes 不含该键）
    const changes: UpdateFeedbackBoardChanges = {};
    const allowed = new Set([
      'sourceType', 'contextSummary', 'parsedIntent', 'category', 'priority',
      'status', 'linkedDesignDoc', 'linkedTaskId', 'linkedCommitSha',
    ]);
    for (const [key, value] of Object.entries(rawChanges as Record<string, unknown>)) {
      if (!allowed.has(key)) {
        await audit(req, {
          actor,
          action: 'feedback.update',
          objectType: 'feedback',
          objectId: requirementId,
          error: validationError(`changes 不支持字段 ${key}`, 'changes'),
        });
        sendAdminError(res, validationError(`changes 不支持字段 ${key}`, 'changes'));
        return;
      }
      if (typeof value === 'string') {
        (changes as Record<string, string>)[key] = value;
      }
    }
    if (Object.keys(changes).length === 0) {
      await audit(req, {
        actor,
        action: 'feedback.update',
        objectType: 'feedback',
        objectId: requirementId,
        error: validationError('changes 不能为空', 'changes'),
      });
      sendAdminError(res, validationError('changes 不能为空', 'changes'));
      return;
    }

    const result = await updateFeedbackBoard(options.registryPrisma, { requirementId, expectedUpdatedAt, changes });
    if (!result.ok) {
      await audit(req, {
        actor,
        action: feedbackActionForChanges(changes),
        objectType: 'feedback',
        objectId: requirementId,
        error: result.error,
      });
      sendOverviewError(res, result.error);
      return;
    }
    await audit(req, {
      actor,
      action: feedbackActionForChanges(changes),
      objectType: 'feedback',
      objectId: requirementId,
      detail: { changes },
    });
    res.status(200).json({ ok: true, data: result.value });
  });

  // ---- 管理动作（A5；全部 requireAdmin + 审计；写/备份/恢复类后端强制 ?confirm=1）----

  // POST /api/v1/admin/backup?confirm=1 → 后台 db-backup（全量或按教师）；/backup/status?jobId= 轮询
  router.post('/backup', legacyUnavailable, requireOwner, async (req: AdminRequest, res) => {
    const actor = req.admin?.email ?? 'unknown';
    if (req.query.confirm !== '1') {
      await audit(req, { actor, action: 'backup.run', objectType: 'backup', error: validationError('缺少确认', 'confirm') });
      sendAdminError(res, validationError('备份操作需要 confirm=1 确认', 'confirm'));
      return;
    }
    const teacherId = readStringBody(req.body, 'teacherId');
    if (teacherId !== undefined) {
      const teacher = await findTeacherListItem(options.registryPrisma, teacherId);
      if (!teacher.ok) {
        await audit(req, { actor, action: 'backup.run', objectType: 'backup', objectId: teacherId, error: teacher.error });
        sendOverviewError(res, teacher.error);
        return;
      }
    }
    const jobId = jobs.create('backup');
    void runSpawnJob(jobs, jobId, {
      command: 'npm',
      args: ['-w', '@teacher-platform/ops', 'run', 'db-backup', '--', '--root', backupRoot],
      cwd: spawnCwd,
      env: { BACKUP_ROOT: backupRoot },
    });
    await audit(req, { actor, action: 'backup.run', objectType: 'backup', objectId: teacherId, detail: { jobId } });
    res.status(202).json({ ok: true, data: { jobId } });
  });

  // GET /api/v1/admin/backup/status?jobId= → 轮询终态 {status, result?, error?}；jobId 不存在 → 404（QA5 契约）
  router.get('/backup/status', legacyUnavailable, requireAdmin, async (req, res) => {
    const jobId = typeof req.query.jobId === 'string' ? req.query.jobId : undefined;
    if (!jobId || jobId.trim() === '') {
      sendAdminError(res, validationError('缺少 jobId', 'jobId'));
      return;
    }
    const job = jobs.get(jobId);
    if (!job) {
      sendAdminError(res, notFound('任务不存在'));
      return;
    }
    res.status(200).json({
      ok: true,
      data: { jobId: job.jobId, status: job.status, ...(job.result !== undefined ? { result: job.result } : {}), ...(job.error !== undefined ? { error: job.error } : {}) },
    });
  });

  // POST /api/v1/admin/restore?confirm=1 → 演练恢复（目标必须匹配 teacher_db_*_restore_* / teacher_platform_restore_*）
  router.post('/restore', legacyUnavailable, requireOwner, async (req: AdminRequest, res) => {
    const actor = req.admin?.email ?? 'unknown';
    if (req.query.confirm !== '1') {
      await audit(req, { actor, action: 'restore.run', objectType: 'backup', error: validationError('缺少确认', 'confirm') });
      sendAdminError(res, validationError('演练恢复需要 confirm=1 确认', 'confirm'));
      return;
    }
    const teacherId = readStringBody(req.body, 'teacherId');
    const target = readStringBody(req.body, 'target');
    if (teacherId === undefined || target === undefined) {
      await audit(req, { actor, action: 'restore.run', objectType: 'backup', error: validationError('缺少字段', 'body') });
      sendAdminError(res, validationError('请求体必须包含 teacherId/target', 'body'));
      return;
    }
    // QA5 要求 1：目标校验镜像 ops assertSafeRestoreDatabaseName（双形态正则；跨通道一致性由单测锁定）
    if (!isSafeRestoreTarget(target)) {
      await audit(req, { actor, action: 'restore.run', objectType: 'backup', objectId: teacherId, error: validationError('目标不合法', 'target') });
      sendAdminError(res, validationError('演练目标必须匹配 teacher_db_*_restore_* 或 teacher_platform_restore_*', 'target'));
      return;
    }
    const teacher = await findTeacherListItem(options.registryPrisma, teacherId);
    if (!teacher.ok) {
      await audit(req, { actor, action: 'restore.run', objectType: 'backup', objectId: teacherId, error: teacher.error });
      sendOverviewError(res, teacher.error);
      return;
    }
    const dumpFile = await resolveLatestDumpForDatabase(backupRoot, teacher.value.databaseName);
    if (!dumpFile) {
      await audit(req, { actor, action: 'restore.run', objectType: 'backup', objectId: teacherId, error: validationError('无备份', 'backup') });
      sendAdminError(res, validationError('未找到该教师的备份 dump，请先执行备份', 'backup'));
      return;
    }
    const jobId = jobs.create('restore');
    void runSpawnJob(jobs, jobId, {
      command: 'npm',
      args: ['-w', '@teacher-platform/ops', 'run', 'db-restore', '--', '--database', teacher.value.databaseName, '--from', dumpFile, '--target', target],
      cwd: spawnCwd,
      env: { BACKUP_ROOT: backupRoot },
    });
    await audit(req, { actor, action: 'restore.run', objectType: 'backup', objectId: teacherId, detail: { jobId, target } });
    res.status(202).json({ ok: true, data: { jobId } });
  });

  return router;
}
