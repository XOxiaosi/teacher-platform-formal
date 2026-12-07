import type { PrismaClient } from '@prisma/client';
import { createStudentService } from '../../features/students/index.js';
import { createStudentRecordsService, createStudentSourceRecordService } from '../../features/student-records/index.js';
import { createAssessmentService } from '../../features/assessments/index.js';
import { createStudentTimelineService } from '../../features/student-timeline/index.js';
import { createScheduleService } from '../../features/scheduling/index.js';
import { createSchedulingWebService } from '../../features/scheduling-web/index.js';
import { createDeleteCompletedSchedule } from '../use-cases/delete-completed-schedule.js';
import { createWorkspaceWebRouter } from '../routes/workspace-web.routes.js';
import { createLessonLedgerService, createPaymentService } from '../../features/payments/index.js';
import { createAiNoteService } from '../../features/ai-notes/index.js';
import { createConversationService } from '../../features/conversation/index.js';
import { createAgentExecutionService } from '../../features/agent-execution/index.js';
import { createTeachingTaskService } from '../../features/teaching-tasks/index.js';
import { createMemoService } from '../../features/memos/index.js';
import { createFeedbackService } from '../../features/feedback/index.js';
import { createFeedbackLifecycle } from '../use-cases/feedback-lifecycle.js';
import {
  createPendingActionAgendaReader,
  createPendingActionService,
} from '../../features/pending-action/index.js';
import {
  createAiClient,
  createRoutingAiClient,
  createProviderConfigRouter,
  createArkAiProviderFromEnv,
  createFailClosedAiProvider,
} from '../../shared/ai-client/index.js';
import type { ProviderConfigRow } from '../../shared/ai-client/provider-router.js';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import { createClientProvider } from '../../shared/database-pool/index.js';
import { createLogger } from '../../shared/logger/index.js';
import { createJobStore } from '../../shared/background-jobs/index.js';
import { createBalanceCalcUseCase } from '../use-cases/balance-calc/index.js';
import { createStudentProfileUseCase } from '../use-cases/student-profile/index.js';
import { createPlannedScheduleUseCase } from '../use-cases/create-planned-schedule/index.js';
import { createScheduleCompleteUseCase } from '../use-cases/schedule-complete/index.js';
import { createLessonCompletionUseCase } from '../use-cases/lesson-completion/index.js';
import { createDailyReviewAssembleUseCase } from '../use-cases/daily-review-assemble/index.js';
import { createSaveRawInputUseCase } from '../use-cases/save-raw-input/index.js';
import { createConfirmPendingActionUseCase } from '../use-cases/confirm-pending-action/index.js';
import { createCancelPendingActionUseCase } from '../use-cases/cancel-pending-action/index.js';
import { createUpdateStudentProfileUseCase } from '../use-cases/update-student-profile/index.js';
import { createRescheduleLessonUseCase } from '../use-cases/reschedule-lesson/index.js';
import { createUpdateLessonRecordUseCase } from '../use-cases/update-lesson-record/index.js';
import { createUpdatePaymentUseCase } from '../use-cases/update-payment/index.js';
import { createUpdateMemoUseCase } from '../use-cases/update-memo/index.js';
import { createUpdateParentFeedbackContentUseCase } from '../use-cases/update-parent-feedback-content/index.js';
import { createLessonStatusFixUseCase } from '../use-cases/lesson-status-fix/index.js';
import { createCaptureScoreFromTextUseCase } from '../use-cases/capture-score-from-text/index.js';
import { createCommunicationService } from '../../features/student-communications/index.js';
import { redactCommunicationCreateReceipts } from '../../features/student-communications/communication-receipts.js';
import { createRequirementService } from '../../features/requirements/index.js';
import { createProviderConfigService } from '../../features/provider-configs/index.js';
import { createProviderUsageService, type ProviderUsageService } from '../../features/provider-usage/index.js';
import { createAiBudgetService } from '../../features/provider-usage/ai-budget-service.js';
import { createMediaAssetService } from '../../features/media/index.js';
import { createMediaAssetRetention, createMediaAssetRetentionWorker } from '../../features/media/index.js';
import { createCaptureService } from '../../features/capture/index.js';
import { redactCaptureSources } from '../../features/capture/capture-record-redaction.js';
import { redactDeferredIntentReceipts } from '../teaching-runtime/deferred-intent-redaction.js';
import { isSafeAdminDatabaseName } from '../../features/admin/teacher-overview.js';
import { createTeacherPreferencesService } from '../../features/teacher-preferences/teacher-preferences-service.js';
import {
  createMediaFileCipherFromEnv,
  createMediaOrphanReaper,
} from '../../features/media/index.js';
import { createCaptureCommunicationFromTextUseCase } from '../use-cases/capture-communication-from-text/index.js';
import { createFieldCipherFromEnv } from '../../shared/field-encryption/index.js';
import { createFeedbackServices } from './feedback-services-assembly.js';
import { createContentSourceAccess, createTeachingContentAccess } from './teaching-content-access.js';
import { createTeachingContentRoutes } from './teaching-content-assembly.js';
import {
  createConfirmationTransactionPort,
  createDatabaseConfirmableActionRegistry,
} from '../confirmation/index.js';
import { createAgendaQuery } from '../agenda/index.js';
import { createConfiguredTeachingRuntime } from './teaching-runtime-config.js';
import { createTeachingTaskRuntimeWorker } from '../teaching-runtime/teaching-task-runtime-worker.js';
import { createTeachingTaskRuntimeRecovery } from '../teaching-runtime/teaching-task-runtime-recovery.js';
import { createAppStorageForMode, createPlatformServicesForMode } from './platform-services-assembly.js';
import { createMediaTenantClientRunner } from './media-tenant-context.js';
import { toTaskRuntimeAvailability } from '../teaching-runtime/runtime-driver.js';
import type {
  CoreRouteDependencies,
  CoreRouterOptions,
  EditRouteDependencies,
  PendingActionDependencies,
} from './types.js';

export { createAppStorageForMode, createPlatformServicesForMode };
export function createCoreRouteDependencies(
  prisma: PrismaClient,
  options?: CoreRouterOptions,
): CoreRouteDependencies {
  const localSafeMode = options?.localSafeMode !== false;
  const legacyAiClientRequired = options?.legacyAiInputRoutesEnabled === true
    || options?.legacyModelCaptureRoutesEnabled === true;
  const defaultAiProvider = legacyAiClientRequired
    ? localSafeMode
      ? createFailClosedAiProvider()
      : createArkAiProviderFromEnv()
    : undefined;
  // S2/S3：业务服务使用请求期 getClient（databaseRouter 注入），单库回退装配期 client
  const clientProvider = createClientProvider(prisma);
  const contentAccess = createTeachingContentAccess(prisma, options);
  const sourceAccess = createContentSourceAccess(clientProvider.getClient, contentAccess);
  // P8 phase-3 批1：字段加密 cipher 统一装配（ENCRYPTION_KEY env；未配置 → undefined 惰性 SAFETY_BLOCK）
  const fieldCipher = createFieldCipherFromEnv();
  let providerUsageService: ProviderUsageService | undefined;
  const budgetService = createAiBudgetService(options?.rawPrisma ?? prisma);
  const trustedClock = options?.trustedClock ?? createDatabaseTrustedClock(prisma);
  const configuredTeachingDriver = options?.teachingRuntimeDriver
    ?? createConfiguredTeachingRuntime(localSafeMode, () => providerUsageService, budgetService, options?.rawPrisma ?? prisma, trustedClock);
  const teachingRuntimeAvailability = options?.teachingRuntimeWorker
    ? toTaskRuntimeAvailability(options.teachingRuntimeWorker.availability)
    : configuredTeachingDriver
      ? toTaskRuntimeAvailability(configuredTeachingDriver.availability)
      : 'unavailable';
  const teachingTasks = createTeachingTaskService({
    prisma,
    getClient: clientProvider.getClient,
    cipher: fieldCipher,
    sourceAccess,
    runtimeAvailability: teachingRuntimeAvailability,
    runtimeVersion: configuredTeachingDriver?.runtimeVersion,
  });
  if (configuredTeachingDriver && options?.dbRouter && !options.dbPool) {
    throw new Error('教学任务恢复需要与数据库路由配套的连接池');
  }
  const teachingRuntimeWorker = options?.teachingRuntimeWorker
    ?? (configuredTeachingDriver
      ? createTeachingTaskRuntimeWorker({
        driver: configuredTeachingDriver,
        recovery: createTeachingTaskRuntimeRecovery({
          prisma,
          tasks: teachingTasks,
          runtimeVersion: configuredTeachingDriver.runtimeVersion,
          pool: options?.dbRouter ? options.dbPool : undefined,
          onError: () => options?.logger?.warn('教学任务恢复扫描未能访问教师数据库'),
        }),
        onError: () => options?.logger?.warn('教学任务恢复未完成，已保留持久状态'),
        runnerOptions: {
          prisma,
          getClient: clientProvider.getClient,
          tasks: teachingTasks,
          cipher: fieldCipher,
          contentAccess,
          sourceAccess,
          actionTokenSigner: options?.confirmation?.actionTokenSigner,
          teacherServiceQueries: () => providerUsageService ? {
            providerUsage: providerUsageService,
            budget: budgetService,
            runtimeAvailability: () => teachingRuntimeAvailability === 'available' ? 'ready'
              : teachingRuntimeAvailability === 'test_only' ? 'test' : 'unavailable',
          } : undefined,
        },
      })
      : undefined);
  const students = createStudentService({ getClient: clientProvider.getClient });
  const studentRecords = createStudentRecordsService({ getClient: clientProvider.getClient,
    cipher: fieldCipher, deletionCallbacks: { redactCommunicationCreateReceipts, redactCaptureSources, redactDeferredIntentReceipts } });
  const studentSources = createStudentSourceRecordService({ getClient: clientProvider.getClient, cipher: fieldCipher });
  const assessments = createAssessmentService({ getClient: clientProvider.getClient, cipher: fieldCipher });
  const studentTimeline = createStudentTimelineService({ getClient: clientProvider.getClient, cipher: fieldCipher });
  const schedules = createScheduleService({ getClient: clientProvider.getClient, cipher: fieldCipher });
  const schedulingWeb = createSchedulingWebService({
    getClient: clientProvider.getClient,
    cipher: fieldCipher,
    completionFactory: (completionOptions) => createLessonCompletionUseCase(completionOptions),
  });
  const workspaceWeb = createWorkspaceWebRouter({ getClient: clientProvider.getClient });
  const memos = createMemoService({ prisma, getClient: clientProvider.getClient, cipher: fieldCipher });
  const agendaPendingActions = createPendingActionAgendaReader({ getClient: clientProvider.getClient });
  const agenda = createAgendaQuery({
    schedules,
    memos,
    pendingActions: agendaPendingActions,
    students,
    trustedClock,
  });
  const plannedSchedules = createPlannedScheduleUseCase({ scheduling: schedules, trustedClock });
  const payments = createPaymentService({ getClient: clientProvider.getClient, cipher: fieldCipher });
  const lessonLedger = createLessonLedgerService({ getClient: clientProvider.getClient, cipher: fieldCipher });
  const lessonStatusCorrections = createLessonStatusFixUseCase({ getClient: clientProvider.getClient, cipher: fieldCipher });
  const scheduleComplete = createScheduleCompleteUseCase({ getClient: clientProvider.getClient, cipher: fieldCipher });
  const balanceCalc = createBalanceCalcUseCase({ getClient: clientProvider.getClient });
  const studentProfile = createStudentProfileUseCase({ getClient: clientProvider.getClient });
  const dailyReview = createDailyReviewAssembleUseCase({
    prisma,
    trustedClock,
    getClient: clientProvider.getClient,
    cipher: fieldCipher,
  });
  // Local-safe mode deliberately omits provider resolution/runtime services.
  // Credential configuration remains reachable only through owner-isolated CRUD,
  // with static URL validation and no DNS/probe/network path.
  const providerRouter = localSafeMode ? undefined : createProviderConfigRouter({
    loadConfigs: async (teacherId: string): Promise<ProviderConfigRow[]> => {
      const rows = await prisma.providerConfig.findMany({
        where: { teacherId, status: 'active' },
        orderBy: { createdAtTs: 'desc' },
        select: {
          id: true,
          providerKind: true,
          providerName: true,
          baseUrl: true,
          apiKeyEnc: true,
          model: true,
          isPrimary: true,
          status: true,
        },
      });
      return rows as unknown as ProviderConfigRow[];
    },
  });
  // Reading saved usage must remain available when all model networking is off.
  providerUsageService = createProviderUsageService({ prisma: options?.rawPrisma ?? prisma });
  const usageLogger = options?.logger ?? createLogger();
  const aiClient = defaultAiProvider
    ? localSafeMode
      ? createAiClient({ provider: defaultAiProvider })
      : createRoutingAiClient({
        defaultProvider: defaultAiProvider,
        resolver: providerRouter!,
        onUsage: (input) => {
          void providerUsageService!.record(input).catch((error: unknown) => {
            usageLogger.warn('provider usage record failed', {
              error: error instanceof Error ? error.message : String(error),
              teacherId: input.teacherId,
            });
          });
        },
      })
    : undefined;
  const providerConfigService = createProviderConfigService(
    localSafeMode
      ? { prisma, allowedCidrs: [], endpointValidation: 'static', runtimeEnabled: false }
      : { prisma },
  );
  const { feedbackV2, feedbackDraftTasks } = createFeedbackServices(prisma, clientProvider.getClient, fieldCipher, configuredTeachingDriver);
  const captureScoreFromText = aiClient
    ? createCaptureScoreFromTextUseCase({ prisma, aiClient, assessments, getClient: clientProvider.getClient })
    : undefined;
  const platformServices = createPlatformServicesForMode(localSafeMode, process.env, budgetService);
  const communicationModeration = platformServices.moderation?.provider === 'local'
    ? platformServices.moderation
    : undefined;
  const communications = createCommunicationService({
    getClient: clientProvider.getClient,
    cipher: fieldCipher,
    ...(communicationModeration
      ? { moderation: communicationModeration, logger: options?.logger ?? createLogger() }
      : {}),
    auditSource: 'manual',
  });
  const captureCommunicationFromText = aiClient
    ? createCaptureCommunicationFromTextUseCase({ prisma, aiClient, communications, getClient: clientProvider.getClient })
    : undefined;
  // P11 t2（对象存储）：存储装配走 StorageBackend 抽象——STORAGE_BACKEND=local（缺省，零破坏）| s3
  // （S3 模式下媒体原文件/导出/归档对象入桶，fileRef 即对象 key；见 shared/storage createAppStorage）
  const storage = createAppStorageForMode(localSafeMode);
  const aiNotes = aiClient
    ? createAiNoteService({ prisma, aiClient, storage, getClient: clientProvider.getClient, cipher: fieldCipher })
    : undefined;
  // P8 S3 媒体证据链（t8）+ P9 阶段二（t3/t6）：媒体资产服务——教师库表（MediaAsset，走 getClient 路由）
  // + 通用存储（rootDir .data，exactRef=media/<teacherId>/<assetId>/original）+ 证据捕获链注入（幂等）
  // + 文件级加密（MEDIA_ENCRYPTION_KEY 独立 env；未配置 → 上传写路径 SAFETY_BLOCK 拒绝明文落盘）
  // + 异步转写作业存储（t6：内存 job 表，owner 隔离；真实 ASR 阶段三 platform-services 预配线）。
  const mediaCipher = createMediaFileCipherFromEnv();
  const mediaJobs = createJobStore({ jobIdPrefix: 'transc_' });
  // P10 t6（平台预配线 A1）：平台预配服务门面（env 级装配，不进教师配置）——
  // 未启用 → {}（asr 缺省，媒体服务占位降级，基线零破坏）；真实 ASR 供应商待用户确认后启用
  const media = createMediaAssetService({
    getClient: clientProvider.getClient,
    withTenantClient: createMediaTenantClientRunner(prisma, options?.dbPool),
    storage,
    sources: studentSources,
    mediaCipher,
    jobs: mediaJobs,
    platformServices,
  });
  // P9 阶段二（t3）：孤儿回收器（引用保护 + 保留期清理；定时任务由调度线接线，默认 30 天保留期）
  const mediaOrphanReaper = createMediaOrphanReaper({
    getClient: clientProvider.getClient,
    storage,
    trustedClock,
  });
  const mediaRetention = createMediaAssetRetention({ storage });
  if (options?.dbRouter && !options.dbPool) throw new Error('媒体原件保留清理需要与数据库路由配套的连接池');
  const mediaRetentionWorker = createMediaAssetRetentionWorker({
    runForClient: (tenantClient) => mediaRetention.runOnce(tenantClient),
    forEachTenantClient: async (run) => {
      if (!options?.dbRouter || !options.dbPool) {
        await run(prisma);
        return;
      }
      const tenantDbs = await prisma.teacherRegistry.findMany({
        select: { databaseName: true },
        distinct: ['databaseName'],
        where: { databaseName: { not: '' } },
        orderBy: { databaseName: 'asc' },
      });
      let incomplete = false;
      for (const { databaseName } of tenantDbs) {
        if (!isSafeAdminDatabaseName(databaseName)) {
          incomplete = true;
          options.logger?.warn('媒体原件保留扫描跳过不安全的教师数据库名');
          continue;
        }
        let tenantClient: PrismaClient;
        try {
          tenantClient = await options.dbPool.acquire(databaseName);
        } catch {
          incomplete = true;
          options.logger?.warn('媒体原件保留扫描无法连接一个教师数据库');
          continue;
        }
        try {
          await run(tenantClient);
        } catch {
          incomplete = true;
          options.logger?.warn('媒体原件保留扫描未能完成一个教师数据库');
        } finally {
          options.dbPool.release(databaseName);
        }
      }
      if (incomplete) throw new Error('媒体原件保留扫描存在租户数据库错误');
    },
    onError: (message) => options?.logger?.warn(message),
  });
  const saveRawInput = aiNotes ? createSaveRawInputUseCase({ aiNotes }) : undefined;
  // T-015 正式捕获链完全不依赖 AI/OCR/ASR；文字先加密持久化，再产出确定性逐字候选。
  const capture = createCaptureService({ prisma, getClient: clientProvider.getClient, cipher: fieldCipher,
    deleteMaterialOriginals: media.deleteRedactedOriginals });
  const conversations = createConversationService({ prisma, getClient: clientProvider.getClient, cipher: fieldCipher });
  // P1 修复（t87）：UserRequirement 是共享库表（与 TeacherRegistry/SessionStore 同库），
  // 装配必须直传共享库 prisma（禁止 getClient 形态——否则 databaseRouter 解析到隔离教师库，
  // 教师未注册在隔离库 TeacherRegistry → FK 违反 500；R8 gate 强制，qa3 t82 实测）
  // P14 D 切片（moderation 接线）：composition 注入可选 moderation adapter——
  // createPlatformServices(env).moderation（未配置 = undefined → service 零影响跳过）+ 审计 logger
  const requirements = createRequirementService({
    prisma,
    moderation: platformServices.moderation,
    logger: options?.logger ?? createLogger(),
  });
  const editClientProvider = options?.rawPrisma
    ? createClientProvider(options.rawPrisma)
    : undefined;
  const edits: EditRouteDependencies | undefined = options?.rawPrisma && editClientProvider
    ? {
      updateStudentProfile: {
        async updateStudentProfile(command) {
          const rawPrisma = await editClientProvider.getClient();
          return createUpdateStudentProfileUseCase({ rawPrisma }).updateStudentProfile(command);
        },
      },
      rescheduleLesson: {
        async rescheduleLesson(command) {
          const rawPrisma = await editClientProvider.getClient();
          return createRescheduleLessonUseCase({ rawPrisma }).rescheduleLesson(command);
        },
      },
      updateLessonRecord: {
        async updateLessonRecord(command) {
          const rawPrisma = await editClientProvider.getClient();
          return createUpdateLessonRecordUseCase({ rawPrisma, cipher: fieldCipher }).updateLessonRecord(command);
        },
      },
      updatePayment: {
        async updatePayment(command) {
          const rawPrisma = await editClientProvider.getClient();
          return createUpdatePaymentUseCase({ rawPrisma, cipher: fieldCipher }).updatePayment(command);
        },
      },
      updateMemo: {
        async updateMemo(command) {
          const rawPrisma = await editClientProvider.getClient();
          return createUpdateMemoUseCase({ rawPrisma, cipher: fieldCipher }).updateMemo(command);
        },
      },
      updateParentFeedbackContent: {
        async updateParentFeedbackContent(command) {
          const rawPrisma = await editClientProvider.getClient();
          return createUpdateParentFeedbackContentUseCase({
            rawPrisma,
            cipher: fieldCipher,
          }).updateParentFeedbackContent(command);
        },
      },
    }
    : undefined;

  let pendingActionDependencies: PendingActionDependencies | undefined;

  if (options?.confirmation) {
    const confirmationClientProvider = createClientProvider(options.confirmation.rawPrisma);
    // P29-W1：确认 registry 显式注入 feedback.updateStatus / payments.create executor 所需的
    // cipher/moderation/logger（与 feedback service 路径同款装配；moderation 仅 local 生效）。
    const transaction = createConfirmationTransactionPort({
      rawPrisma: options.confirmation.rawPrisma,
      getClient: confirmationClientProvider.getClient,
      cipher: fieldCipher,
      registryFactory: (tx) => createDatabaseConfirmableActionRegistry(tx, {
        sourceAccess,
        cipher: fieldCipher,
        moderation: platformServices.moderation?.provider === 'local'
          ? platformServices.moderation
          : undefined,
        logger: options?.logger ?? createLogger(),
      }),
    });
    const pendingActions = createPendingActionService({
      prisma: options.confirmation.rawPrisma,
      getClient: confirmationClientProvider.getClient,
      actionTokenSigner: options.confirmation.actionTokenSigner,
      conversationOwner: {
        async getOwnedConversation(input) {
          return conversations.getConversation(input);
        },
      },
      cipher: fieldCipher,
    });
    pendingActionDependencies = {
      pendingActions,
      confirmPendingAction: createConfirmPendingActionUseCase({
        actionTokenSigner: options.confirmation.actionTokenSigner,
        transaction,
      }),
      cancelPendingAction: createCancelPendingActionUseCase({ transaction }),
    };
  }

  // The formal web and WeChat callers use teaching-task/DSH. Keep the old
  // HTTP adapter reachable only when a legacy test explicitly injects it;
  // normal startup no longer constructs a second model/tool runtime.
  const legacyAgent = options?.agentConverse
    ? {
      agentConverse: options.agentConverse,
      agentExecutions: createAgentExecutionService({
        prisma,
        getClient: clientProvider.getClient,
        cipher: fieldCipher,
      }),
    }
    : undefined;

  return {
    agenda: { agenda },
    teachingContent: createTeachingContentRoutes(prisma, options, media),
    teachingTasks,
    teachingRuntimeWorker,
    edits,
    conversations: {
      conversations,
      pendingActions: pendingActionDependencies?.pendingActions,
    },
    pendingActions: pendingActionDependencies,
    students: { students, studentProfile, balanceCalc },
    studentRecords: {
      records: studentRecords,
      sources: studentSources,
      assessments,
      timeline: studentTimeline,
      communications,
      ...(captureScoreFromText ? { captureScoreFromText } : {}),
      ...(captureCommunicationFromText ? { captureCommunicationFromText } : {}),
    },
    schedules: { schedules, plannedSchedules, scheduleComplete },
    schedulingWeb: { schedulingWeb, deleteCompletedSchedule: createDeleteCompletedSchedule({ getClient: clientProvider.getClient, cipher: fieldCipher }) },
    workspaceWeb,
    teachingPreferences: createTeacherPreferencesService({ getClient: clientProvider.getClient, cipher: fieldCipher }),
    payments: { payments, ledger: lessonLedger, lessonStatusCorrections },
    dailyReview: { dailyReview },
    ...(saveRawInput ? { aiInput: { saveRawInput } } : {}),
    capture: { capture },
    ...(legacyAgent ? { agent: legacyAgent } : {}),
    feedback: {
      feedbackV2,
      feedbackLifecycle: createFeedbackLifecycle({ getClient: (editClientProvider ?? clientProvider).getClient, cipher: fieldCipher, moderation: platformServices.moderation }),
      feedbackDraftTasks,
      feedbackService: createFeedbackService({
        prisma,
        trustedClock,
        getClient: clientProvider.getClient,
        cipher: fieldCipher,
        moderation: platformServices.moderation?.provider === 'local' ? platformServices.moderation : undefined,
        logger: options?.logger ?? createLogger(),
      }),
    },
    requirements: { requirements },
    media: { media, orphanReaper: mediaOrphanReaper, retentionWorker: mediaRetentionWorker },
    providerConfig: { providerConfigService },
    usage: { providerUsageService, budgetService },
    ...(providerRouter && providerUsageService
      ? { provider: { providerRouter, providerUsageService, budgetService } }
      : {}),
  };
}
