import { Router } from 'express';
import type { PrismaClient } from '@prisma/client';
import { createCoreRouteDependencies } from '../composition/core-route-dependencies.js';
import type { CoreRouterOptions } from '../composition/types.js';
import { createConversationRouter } from './conversation.routes.js';
import { createTeachingTaskRouter } from './teaching-tasks.routes.js';
import { createPendingActionRouter } from './pending-action.routes.js';
import { createStudentRouter } from './students.routes.js';
import { createScheduleRouter } from './schedules.routes.js';
import { createSchedulingWebRouter } from './scheduling-web.routes.js';
import { createPaymentRouter } from './payments.routes.js';
import { createDailyReviewRouter } from './daily-review.routes.js';
import { createAiInputRouter } from './ai-input.routes.js';
import { createCaptureRouter } from './capture.routes.js';
import { createAgentRouter } from './agent.routes.js';
import { createAgendaRouter } from './agenda.routes.js';
import { createEditRouter } from './edit.routes.js';
import { createFeedbackRouter } from './feedback.routes.js';
import { createStudentRecordsRouter } from './student-records.routes.js';
import { createStudentRecordSourceRouter } from './student-record-source.routes.js';
import { createRequirementRouter } from './requirements.routes.js';
import { createProviderConfigRouter as createProviderConfigRoutes } from './provider-config.routes.js';
import { createUsageRouter } from './usage.routes.js';
import { createMediaRouter } from './media.routes.js';
import { createMaterialsRouter } from './materials.routes.js';
import { createTeacherPreferencesRouter } from './teacher-preferences.routes.js';
import { createPrivacyRouter } from './privacy.routes.js';

export type { CoreRouterOptions };

/** 请求级数据库上下文的最小视图（dbRouter 注入；避免直接 import middleware 实现）。 */
interface RoutedDbView {
  db?: { dbName?: string };
}
export function createCoreRouter(prisma: PrismaClient, options?: CoreRouterOptions): Router {
  const router = Router();
  const dependencies = options?.dependencies ?? createCoreRouteDependencies(prisma, options);

  if (options?.dbRouter) {
    // 前置数据库路由：解析 teacherId → databaseName → req.db（requireAuth 在前层已保证 teacherId）
    router.use(options.dbRouter);

    // 响应结束后释放请求占用，供连接池回收。
    if (options.dbPool) {
      router.use((req, res, next) => {
        const routed = req as RoutedDbView;
        const dbName = routed.db?.dbName;
        if (dbName) {
          const release = () => options.dbPool!.release(dbName);
          res.on('finish', release);
          res.on('close', release);
        }
        next();
      });
    }
  }

  if (dependencies.pendingActions) {
    router.use(createPendingActionRouter(dependencies.pendingActions));
  }

  router.use(createAgendaRouter(dependencies.agenda));
  if (dependencies.edits) {
    router.use(createEditRouter(dependencies.edits, {
      legacyPaymentEditEnabled: options?.legacyPaymentEditEnabled === true,
    }));
  }
  router.use(createConversationRouter(
    dependencies.conversations.conversations,
    dependencies.conversations.pendingActions,
  ));
  router.use(createStudentRouter(dependencies.students));
  if (dependencies.teachingTasks) {
    router.use(createTeachingTaskRouter(dependencies.teachingTasks, {
      runtimeWorker: dependencies.teachingRuntimeWorker,
    }));
  }
  router.use(createStudentRecordsRouter(dependencies.studentRecords, {
    legacyModelCaptureRoutesEnabled: options?.legacyModelCaptureRoutesEnabled === true,
  }));
  router.use(createStudentRecordSourceRouter(dependencies.studentRecords));
  router.use(createScheduleRouter(dependencies.schedules));
  router.use(createSchedulingWebRouter(dependencies.schedulingWeb.schedulingWeb, dependencies.schedulingWeb.deleteCompletedSchedule));
  if (dependencies.workspaceWeb) router.use(dependencies.workspaceWeb);
  if (dependencies.teachingPreferences) router.use(createTeacherPreferencesRouter(dependencies.teachingPreferences));
  router.use(createPaymentRouter(dependencies.payments));
  router.use(createDailyReviewRouter(dependencies.dailyReview));
  router.use(createCaptureRouter(dependencies.capture));
  if (dependencies.media && options?.authService) {
    router.use(createMaterialsRouter(dependencies.media.media, dependencies.capture.capture, options.authService, dependencies.teachingTasks));
  }
  if (options?.legacyAiInputRoutesEnabled === true && dependencies.aiInput) {
    router.use(createAiInputRouter(dependencies.aiInput));
  }
  if (dependencies.agent) {
    router.use(createAgentRouter(dependencies.agent));
  }
  router.use(createFeedbackRouter(dependencies.feedback));
  if (dependencies.teachingContent) router.use(dependencies.teachingContent);
  router.use(createRequirementRouter(dependencies.requirements));
  // 平台共享库服务；路由内部校验登录与归属。
  if (dependencies.providerConfig && options?.authService) {
    router.use(createProviderConfigRoutes(dependencies.providerConfig.providerConfigService, options.authService));
  }
  const usage = dependencies.usage ?? dependencies.provider;
  if (usage && options?.authService) {
    router.use(createUsageRouter(usage.providerUsageService, options.authService, usage.budgetService));
  }
  // P8 S3 媒体证据链（t8）：上传/下载路由——教师库表（MediaAsset），路由内部 requireAuth
  if (options?.legacyMediaRoutesEnabled === true && dependencies.media && options?.authService) {
    router.use(createMediaRouter(dependencies.media.media, options.authService));
  }
  // P8 隐私自助化（t29）：导出/注销 API——requireAuth + owner 隔离，路由内部 requireAuth
  if (options?.privacy && options.authService) {
    router.use(createPrivacyRouter(options.privacy));
  }

  return router;
}
