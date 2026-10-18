import { Router } from 'express';
import type { PrismaClient } from '@prisma/client';
import type { Logger } from '../../shared/logger/index.js';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import { getRequestDb, runWithRequestDb, type DatabaseClientPool } from '../../shared/database-pool/index.js';
import { runAsTeacher } from '../../shared/ai-client/index.js';
import { createFieldCipherFromEnv } from '../../shared/field-encryption/index.js';
import type { AuthService } from '../../features/auth/index.js';
import {
  createChannelConversationService,
  createChannelIdentityService,
  createChannelMessageService,
  createInboundMessageService,
  createInMemoryMessageQueue,
  createWechatAgentLoop,
  createWechatConversationResolver,
  createWechatMessageRouter,
  createWechatOutboundSender,
  createWechatUnboundRecoveryScanner,
  parseWechatIlinkEnv,
  type ChannelMessageService,
  type InboundMessageService,
  type NormalizedInboundMessage,
  type WechatIlinkConfig,
} from '../../features/wechat/index.js';
import { createIlinkLoginProvider } from '../../features/wechat/ilink-login-provider.js';
import { createWechatConnectionService } from '../../features/wechat/wechat-connection-service.js';
import { createWechatConnectionRouter } from '../../features/wechat/wechat-connection.routes.js';
import { createWechatSessionRepository } from '../../features/wechat/wechat-session-repository.js';
import { createWechatMediaReceiver } from '../../features/wechat/ilink-media.js';
import { createWechatMessageHistory } from '../../features/wechat/wechat-message-history.js';
import { createWechatConfirmationPresentation } from '../../features/wechat/wechat-confirmation-presentation.js';
import { createWechatSessionRuntime } from '../../features/wechat/wechat-session-runtime.js';
import { createWechatTeachingTaskAgent } from '../teaching-runtime/wechat-teaching-task-agent.js';
import { createWechatConfirmationCommands } from '../teaching-runtime/wechat-confirmation-commands.js';
import type { CoreRouteDependencies } from './types.js';
import { classifyPersistedWechatExecution, type PersistedWechatExecutionState } from '../../features/wechat/recovery-scanner.js';

/**
 * WeChat iLink 装配工厂（P8 t20 装配 + P9 W0 真实 transport，设计 p7-wechat-ilink-design.md §12）。
 *
 * - 由 index.ts（装配线独占）在 WECHAT_ILINK_ENABLED=true 时调用；未启用不创建（零破坏，同 admin 先例）；
 * - 复用 core-route-dependencies 的 teaching-task service + DSH worker（渠道不再拥有另一套 Agent loop）；
 * - runInTeacherContext：worker 在 HTTP 请求外运行——pool.acquire(教师库) + runWithRequestDb 建立
 *   请求级数据库上下文（conversation/agent-execution/tool 的 getClient 由此路由到教师库）；单库形态透传；
 * - W0 真实 transport（协议冻结 p9-w0-wechat-ilink-protocol-freeze.md）：
 *   - 出站 sendmessage：每教师扫码会话的 ilinkHttpClient + contextStore（回复前置
 *     context_token）→ createIlinkOutboundAdapter（Result 信封，错误码对齐 CommonError）；
 *   - 入站长轮询：createIlinkLongPollDriver（getupdates 40s + 退避 + session 过期终止）→ start 时
 *     投递归一化消息给 inboundService.receiveWebhook（claim 持久幂等 + 入队，复用 webhook 同款流水线）；
 *   - 凭证纪律：正式会话由扫码取得并加密持久化；不回退共享 bot_token，不向浏览器返回凭据；
 * - 生命周期：runtime.start() 启动队列 worker + 未绑定恢复扫描 + 长轮询 driver；stop() 供优雅退出钩子。
 */

export interface CreateWechatFeatureOptions {
  config: WechatIlinkConfig;
  prisma: PrismaClient;
  authService: AuthService;
  coreDeps: CoreRouteDependencies;
  /** 教师库连接池（生产 dbRouter 形态；单库形态不传 → runInTeacherContext 透传） */
  pool?: DatabaseClientPool;
  logger?: Logger;
}

export interface WechatFeature {
  loginRouter: Router;
  messageRouter: Router;
  runtime: {
    start(): void;
    stop(): Promise<void>;
  };
}

/** A resolved callback acknowledges this message to the upstream cursor. Only
 * persistence failures need replay; durable rows belong to the recovery scanner. */
export function createDurableWechatReceiver(options: {
  inboundService: Pick<InboundMessageService, 'receiveWebhook'>;
  channelMessageService: Pick<ChannelMessageService, 'getByExternalMessageId'>;
  logger?: Logger;
}): (message: NormalizedInboundMessage) => Promise<void> {
  return async message => {
    try {
      const result = await options.inboundService.receiveWebhook(message);
      if (result.ok) return;
      // An unbind racing with receipt, or invalid content, is a terminal filter.
      if (result.error.code === 'NOT_FOUND' || result.error.code === 'VALIDATION_ERROR') return;
      const persisted = await options.channelMessageService.getByExternalMessageId(message.channel, message.externalMessageId);
      if (persisted.ok && persisted.value?.direction === 'inbound') {
        options.logger?.warn('wechat durable message awaits recovery', { externalMessageId: message.externalMessageId });
        return;
      }
    } catch { /* Unknown receipt state must not acknowledge the provider cursor. */ }
    throw new Error('微信消息尚未确认持久接收，请稍后重试');
  };
}

/**
 * worker 在请求外运行：复核启用教师及库名 → pool.acquire → 教师库上下文（runWithRequestDb）
 * + 教师身份上下文（runAsTeacher，provider 路由必需——routing-ai-client currentTeacherId 读它）。
 * 与 HTTP coreGuard 顺序一致（requireAuth → runAsTeacher → dbRouter/runWithRequestDb，双 ALS 并存）。
 * P1 修复（qa3 t26）：原实现缺 runAsTeacher → wechat worker currentTeacherId 恒 '' → provider 回退默认，
 * 教师自定义 ProviderConfig 失效（ARK 无 key 时 agent 必失败）。
 */
export function createRunInTeacherContext(pool: DatabaseClientPool | undefined, prisma: PrismaClient) {
  return async function runInTeacherContext<T>(teacherId: string, fn: () => Promise<T>): Promise<T> {
    const teacher = await prisma.teacherRegistry.findFirst({ where: { id: teacherId, status: 'active' }, select: { databaseName: true } });
    if (!teacher) throw new Error('教师账号当前不可用');
    if (!pool) return runAsTeacher(teacherId, fn);
    const dbName = teacher.databaseName;
    const client = await pool.acquire(dbName);
    try {
      return await runWithRequestDb({ client, dbName }, () => runAsTeacher(teacherId, () => fn()));
    } finally {
      pool.release(dbName);
    }
  };
}

export function createWechatFeature(options: CreateWechatFeatureOptions): WechatFeature {
  const { config, prisma, authService, coreDeps, pool } = options;
  const logger = options.logger;

  // 共享库服务（ChannelIdentity/ChannelMessage 与 TeacherRegistry/SessionStore 同库）
  const identityService = createChannelIdentityService({ prisma });
  const channelMessageService = createChannelMessageService({ prisma });
  const clock = createDatabaseTrustedClock(prisma);
  const cipher = createFieldCipherFromEnv();
  if (!cipher) throw new Error('微信连接需要平台加密配置');
  const sessionRepository = createWechatSessionRepository(prisma, cipher);
  const sessions = createWechatSessionRuntime({ config, repository: sessionRepository, logger });

  // S3 Agent 闭环：渠道只做身份/队列/收发，规划与工具循环统一进入 teaching-task/DSH。
  const runInTeacherContext = createRunInTeacherContext(pool, prisma);
  // S5 多会话：渠道会话映射（共享库）+ 平台 Conversation（教师库，经 coreDeps）
  const channelConversations = createChannelConversationService({ prisma });
  const teachingTasks = coreDeps.teachingTasks;
  if (!teachingTasks) throw new Error('WeChat 功能需要 teaching-task 服务');
  const conversationResolver = createWechatConversationResolver({
    conversationService: teachingTasks,
    channelConversations,
    clock,
    runtimeOwner: 'dsh-v1',
  });
  if (!coreDeps.pendingActions) throw new Error('WeChat D07 requires pending-action and confirmation services');
  const confirmationCommands = createWechatConfirmationCommands({
    pendingActions: coreDeps.pendingActions.pendingActions,
    confirmPendingAction: coreDeps.pendingActions.confirmPendingAction,
    clock,
    presentedActionIds: createWechatConfirmationPresentation({ prisma,
      getClient: async () => {
        const client = pool ? getRequestDb()?.client : prisma;
        if (!client) throw new Error('Teacher database context unavailable');
        return client;
      }, cipher }),
  });
  const teachingTaskAgent = createWechatTeachingTaskAgent({
    tasks: teachingTasks,
    runtimeWorker: coreDeps.teachingRuntimeWorker,
  });
  const agentLoop = createWechatAgentLoop({
    agentConverse: teachingTaskAgent,
    conversationResolver,
    confirmationCommands,
    mediaReceiver: coreDeps.media ? createWechatMediaReceiver({ media: coreDeps.media.media, capture: coreDeps.capture.capture }) : undefined,
    runInTeacherContext,
  });

  // W0 真实 transport（协议冻结 p9-w0）：iLink HTTP client + context store + 出站适配器 + 入站长轮询 driver。
  // 正式出站仅使用当前教师已保存并仍有效的扫码会话；凭据不出现在回复或业务导出。
  const outbound = createWechatOutboundSender({
    channelMessageService,
    adapter: sessions.adapter,
    clock,
    maxTextLength: config.maxTextLength,
  });

  // 队列 + 入站 + 恢复扫描（生命周期由 runtime 管理）
  const queue = createInMemoryMessageQueue({ maxSize: 1000 });
  const inboundService = createInboundMessageService({
    channelMessageService,
    identityService,
    queue,
    clock,
    agentLoop,
    outbound,
  });

  async function inspectPersistedMessage(input: { teacherId: string; clientRequestId: string }): Promise<PersistedWechatExecutionState> {
    return runInTeacherContext(input.teacherId, async () => {
      const tenantDb = pool ? getRequestDb()?.client : prisma;
      if (!tenantDb) throw new Error('教师数据库上下文暂不可用');
      const execution = await tenantDb.agentExecution.findUnique({
        where: { teacherId_clientRequestId: { teacherId: input.teacherId, clientRequestId: input.clientRequestId } },
        include: { task: { include: { steps: true } } },
      });
      if (!execution) return 'absent';
      const task = execution.task;
      if (!task) return 'uncertain';
      const clockRows = await tenantDb.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS "now"`;
      const now = clockRows[0]?.now;
      if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new Error('教学执行可信时间不可用');
      // A live task lease always wins over a reply event: it means the runtime
      // still owns the task, so recovery must leave the channel row untouched.
      if (task.leaseToken && task.leaseExpiresAtTs && task.leaseExpiresAtTs > now) return 'active';
      if (task.currentExecutionId !== execution.id) return 'uncertain';
      const assistantReply = await tenantDb.conversationTurn.findFirst({
        where: { teacherId: input.teacherId, executionId: execution.id, role: 'assistant', eventKind: 'assistant_message',
          redactedAtTs: null, invalidatedAtTs: null },
        select: { id: true },
      });
      return classifyPersistedWechatExecution({
        execution: { id: execution.id, status: execution.status, stage: execution.stage },
        task: {
          currentExecutionId: task.currentExecutionId,
          status: task.status,
          attemptCount: task.attemptCount,
          steps: task.steps,
          resumeFromVersion: task.resumeFromVersion,
          resumeExecutionId: task.resumeExecutionId,
          leaseToken: task.leaseToken,
          leaseExpiresAtTs: task.leaseExpiresAtTs,
        },
        assistantReplyExists: assistantReply !== null,
      }, now);
    });
  }

  const recoveryScanner = createWechatUnboundRecoveryScanner({
    channelMessageService,
    identityService,
    queue,
    clock,
    intervalMs: config.recoveryIntervalMs,
    maxPendingMs: config.unboundMaxPendingMs,
    inspectPersistedMessage,
  });

  const connectionService = createWechatConnectionService({
    provider: createIlinkLoginProvider(), repository: sessionRepository, ttlMs: config.stateTtlMs,
    maxAttempts: config.maxStateKeys, activate: sessions.activate, deactivate: sessions.deactivate, runtimeStatus: sessions.status,
  });
  const loginRouter = createWechatConnectionRouter(authService, connectionService, createWechatMessageHistory(prisma));
  const messageRouter = createWechatMessageRouter({
    config,
    inboundService,
  });

  return {
    loginRouter,
    messageRouter,
    runtime: {
      start() {
        queue.start(async (msg) => {
          const result = await inboundService.processMessage(msg);
          if (!result.ok) {
            logger?.error('wechat inbound process failed', { error: result.error, externalMessageId: msg.externalMessageId });
          }
        });
        recoveryScanner.start();
        // W0 入站长轮询：driver 投递已归一化的 NormalizedInboundMessage（parseIlinkInboundMessage 在
        // driver 内完成）→ receiveWebhook（claim 持久幂等 + 入队，与 webhook 入口同流水线）。
        // 单个会话恢复失败只记脱敏日志，不影响其他教师和网页端。
        void sessions
          .start(createDurableWechatReceiver({ inboundService, channelMessageService, logger }))
          .catch(() => logger?.error('wechat session restore failed'));
        logger?.info('wechat iLink feature started');
      },
      async stop() {
        await sessions.stop();
        recoveryScanner.stop();
        await queue.stop();
      },
    },
  };
}

export { parseWechatIlinkEnv };
