import { createHash } from 'node:crypto';
import { err, internalError, notFound, ok, validationError, versionConflict, type CommonError } from '@teacher-platform/contracts';
import { Prisma, type PrismaClient } from '@prisma/client';
import { createFieldCipherFromEnv, decryptJsonFieldValue, encryptJsonFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import { resolveFeedbackEvidence } from './feedback-evidence-resolver.js';
import { createFeedbackWriter } from './create-feedback.js';
import { writeFeedbackRevision } from './feedback-revision-writer.js';
import type { CreateFeedbackDraftTaskInput, FeedbackDraftContextExecutor, FeedbackDraftGeneration, FeedbackDraftGeneratorExecutor, FeedbackDraftTaskData, FeedbackDraftTaskService, FeedbackDraftTaskStatus } from './types.js';

type Client = PrismaClient | Prisma.TransactionClient;
type StoredRequest = Omit<CreateFeedbackDraftTaskInput, 'teacherId'> & {
  initialEvidence?: FeedbackDraftGeneration['evidence'];
  windowStart?: string;
  windowEnd?: string;
  revisionOfFeedbackId?: string;
  expectedUpdatedAt?: string;
  newVersion?: boolean;
};

type TaskRow = {
  id: string; teacherId: string; studentId: string; clientRequestId: string; requestFingerprint: string;
  status: string; version: number; attemptCount: number; retryable: boolean; requestCiphertext: string;
  draftCiphertext: string | null; generationCiphertext: string | null; errorCiphertext: string | null;
  savedFeedbackId: string | null; resultFeedbackId?: string | null; createdAtTs: Date; updatedAtTs: Date;
};
const RUNNING_LEASE_MS = 5 * 60 * 1000;

function fingerprint(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function retryable(error: CommonError): boolean {
  return error.code === 'INTERNAL_ERROR' || error.code === 'RATE_LIMITED' || error.code === 'BUDGET_EXCEEDED';
}

function status(value: string): FeedbackDraftTaskStatus {
  if (value === 'running' || value === 'succeeded' || value === 'failed' || value === 'evidence_changed' || value === 'uncertain' || value === 'saved') return value;
  return 'uncertain';
}

function validateIdList(values: string[] | undefined, field: 'lessonIds' | 'recordIds'): CommonError | null {
  if (values === undefined) return null;
  if (values.length === 0 || values.some((value) => typeof value !== 'string' || value.trim() === '')) {
    return validationError(`${field} 如提供必须包含非空 ID`, field);
  }
  const normalized = values.map((value) => value.trim());
  if (new Set(normalized).size !== normalized.length) return validationError(`${field} 不允许重复`, field);
  return null;
}

/** Durable orchestration around the existing, backwards-compatible generator. */
export function createFeedbackDraftTaskService(options: {
  prisma: PrismaClient;
  getClient?: () => Promise<PrismaClient>;
  cipher?: FieldCipher;
  context: FeedbackDraftContextExecutor;
  generator: FeedbackDraftGeneratorExecutor;
  writeGuard?: (tx: Prisma.TransactionClient) => Promise<void>;
}): FeedbackDraftTaskService {
  const getClient = options.getClient ?? (async () => options.prisma);
  const cipher = options.cipher ?? createFieldCipherFromEnv();
  const saveFeedback = createFeedbackWriter({ prisma: options.prisma, getClient, cipher, writeGuard: options.writeGuard });

  function decode<T>(value: string | null): T | null {
    if (!value) return null;
    return decryptJsonFieldValue(cipher, value) as T;
  }

  function dto(row: TaskRow): FeedbackDraftTaskData {
    const request = decode<StoredRequest>(row.requestCiphertext) ?? {} as StoredRequest;
    // Completion polling needs only a receipt. Never reopen saved internal
    // payloads, which can contain source material deleted after generation.
    if ((row.savedFeedbackId || row.resultFeedbackId) && request.autoSave) return {
      id: row.id, studentId: row.studentId, status: 'saved', version: row.version,
      attemptCount: row.attemptCount, retryable: false, request: { studentId: row.studentId, autoSave: true },
      draft: { title: '', content: '' }, generation: null, error: null,
      savedFeedbackId: row.savedFeedbackId || row.resultFeedbackId!, createdAt: row.createdAtTs, updatedAt: row.updatedAtTs,
    };
    const draft = decode<{ title: string; content: string }>(row.draftCiphertext) ?? { title: request.title ?? '', content: request.content ?? '' };
    const generation = decode<FeedbackDraftGeneration>(row.generationCiphertext);
    const failure = decode<{ message: string; code?: string }>(row.errorCiphertext);
    return { id: row.id, studentId: row.studentId, status: status(row.status), version: row.version,
      attemptCount: row.attemptCount, retryable: row.retryable, request, draft, generation, error: failure,
      savedFeedbackId: row.savedFeedbackId, createdAt: row.createdAtTs, updatedAt: row.updatedAtTs };
  }

  async function owned(client: Client, teacherId: string, taskId: string): Promise<TaskRow | null> {
    return await client.feedbackDraftTask.findFirst({ where: { id: taskId, teacherId } }) as TaskRow | null;
  }

  async function databaseNow(client: Client): Promise<Date | null> {
    const result = await createDatabaseTrustedClock(client).now();
    return result.ok ? result.value : null;
  }

  async function taskUpdatedAt(client: Client): Promise<Date | null> {
    return databaseNow(client);
  }

  async function saveGeneratedTask(client: Client, task: TaskRow): Promise<FeedbackDraftTaskData> {
    if (task.status !== 'succeeded' || !decode<StoredRequest>(task.requestCiphertext)?.autoSave) return dto(task);
    const draft = dto(task).draft;
    const storedRequest = decode<StoredRequest>(task.requestCiphertext)!;
    let problem: CommonError | undefined;
    try {
      const request = decode<StoredRequest>(task.requestCiphertext)!;
      const result = request.revisionOfFeedbackId
        ? await writeFeedbackRevision({ prisma: await getClient(), cipher, teacherId: task.teacherId,
          taskId: task.id, taskVersion: task.version, feedbackId: request.revisionOfFeedbackId,
          expectedUpdatedAt: request.expectedUpdatedAt!, title: draft.title, content: draft.content, newVersion: request.newVersion, writeGuard: options.writeGuard })
        : await saveFeedback({ teacherId: task.teacherId, studentId: task.studentId,
        title: draft.title, content: draft.content, generationTaskId: task.id,
        generationTaskVersion: task.version, clientRequestId: `feedback-draft:${task.id}` });
      if (!result.ok) problem = result.error;
    } catch { problem = internalError('保存服务暂不可用'); }
    if (problem) {
      const evidenceChanged = !storedRequest.revisionOfFeedbackId && problem.code === 'VERSION_CONFLICT';
      const now = await taskUpdatedAt(client);
      if (now) await client.feedbackDraftTask.updateMany({
        where: { id: task.id, teacherId: task.teacherId, status: 'succeeded', version: task.version, savedFeedbackId: null },
        data: { ...(evidenceChanged ? { status: 'evidence_changed' } : {}), retryable: !evidenceChanged, errorCiphertext: encryptJsonFieldValue(cipher, {
          code: evidenceChanged ? 'EVIDENCE_CHANGED' : 'AUTOSAVE_FAILED', message: evidenceChanged ? '生成依据已变化，旧正文已保留供查看，请重新读取事实后成稿。' : `反馈已生成，但自动保存未完成：${problem.message}。正文已保留，可重试保存。`,
        }), version: { increment: 1 }, updatedAtTs: now },
      });
    }
    return dto((await owned(client, task.teacherId, task.id)) ?? task);
  }

  async function finalizeAttemptAndTask(
    client: Client,
    task: TaskRow,
    runVersion: number,
    attemptId: string,
    attemptData: Prisma.FeedbackDraftAttemptUpdateManyMutationInput,
    taskData: Prisma.FeedbackDraftTaskUpdateManyMutationInput,
  ): Promise<boolean> {
    const write = async (tx: Client) => {
      const attemptChanged = await tx.feedbackDraftAttempt.updateMany({
        where: { id: attemptId, status: 'running', modelCallEndedAtTs: null },
        data: attemptData,
      });
      if (attemptChanged.count !== 1) throw new Error('ATTEMPT_CAS_CONFLICT');
      const taskChanged = await tx.feedbackDraftTask.updateMany({
        where: { id: task.id, teacherId: task.teacherId, status: 'running', version: runVersion },
        data: taskData,
      });
      if (taskChanged.count !== 1) throw new Error('TASK_CAS_CONFLICT');
    };
    try {
      if ('$transaction' in client && typeof client.$transaction === 'function') await client.$transaction(write);
      else await write(client);
      return true;
    } catch {
      return false;
    }
  }

  async function finishEvidenceChanged(client: Client, task: TaskRow, runVersion: number, attemptId: string): Promise<FeedbackDraftTaskData> {
    const problem = { message: '生成前所选依据已变化，请重新整理后生成', code: 'EVIDENCE_CHANGED' };
    const endedAt = await databaseNow(client);
    if (!endedAt) return await finishFailure(client, task, runVersion, attemptId, internalError('数据库可信时间不可用'));
    const finalized = await finalizeAttemptAndTask(client, task, runVersion, attemptId,
      { status: 'evidence_changed', modelCallEndedAtTs: endedAt, updatedAtTs: endedAt, errorCiphertext: encryptJsonFieldValue(cipher, problem) },
      { status: 'evidence_changed', retryable: false, errorCiphertext: encryptJsonFieldValue(cipher, problem), version: { increment: 1 }, updatedAtTs: endedAt });
    if (!finalized) return dto((await owned(client, task.teacherId, task.id))!);
    return dto((await owned(client, task.teacherId, task.id))!);
  }

  async function reconcileStaleRunning(client: Client, task: TaskRow): Promise<TaskRow> {
    if (task.status !== 'running') return task;
    const attempt = await client.feedbackDraftAttempt.findFirst({ where: { taskId: task.id }, orderBy: { createdAtTs: 'desc' },
      select: { id: true, createdAtTs: true, modelCallStartedAtTs: true, modelCallEndedAtTs: true } });
    const leaseAt = attempt?.modelCallStartedAtTs ?? attempt?.createdAtTs;
    const current = await databaseNow(client);
    const inconsistentEndedAttempt = Boolean(attempt?.modelCallEndedAtTs);
    if (!attempt || !leaseAt || !current || (!inconsistentEndedAttempt && current.getTime() - leaseAt.getTime() < RUNNING_LEASE_MS)) return task;
    const write = async (tx: Client) => {
      const now = await taskUpdatedAt(tx);
      if (!now) return;
      const changed = await tx.feedbackDraftTask.updateMany({ where: { id: task.id, teacherId: task.teacherId, status: 'running', version: task.version },
        data: { status: 'uncertain', retryable: true, errorCiphertext: encryptJsonFieldValue(cipher, { message: '上次生成未收到完成回执，可重试恢复', code: 'UNCERTAIN' }), version: { increment: 1 }, updatedAtTs: now } });
      if (changed.count) await tx.feedbackDraftAttempt.updateMany({ where: { id: attempt.id, status: 'running', modelCallEndedAtTs: null }, data: { status: 'uncertain', updatedAtTs: now } });
    };
    if ('$transaction' in client && typeof client.$transaction === 'function') await client.$transaction(write);
    else await write(client);
    return (await owned(client, task.teacherId, task.id)) ?? task;
  }

  async function run(taskId: string, teacherId: string, attemptRequestId: string): Promise<FeedbackDraftTaskData> {
    const client = await getClient();
    const task = await owned(client, teacherId, taskId);
    if (!task) throw new Error('task disappeared');
    const request = decode<StoredRequest>(task.requestCiphertext);
    if (!request) throw new Error('SAFETY_BLOCK: 反馈草稿请求无法解密');
    const attempt = await client.feedbackDraftAttempt.findUnique({ where: { taskId_clientRequestId: { taskId, clientRequestId: attemptRequestId } } });
    if (!attempt) throw new Error('attempt disappeared');
    // The marker is intentionally committed before provider work. A duplicate
    // request therefore cannot issue a second model call after a process crash.
    const startedAt = await databaseNow(client);
    if (!startedAt) return await finishFailure(client, task, task.version, attempt.id, internalError('数据库可信时间不可用'));
    const claimed = await client.feedbackDraftAttempt.updateMany({ where: { id: attempt.id, modelCallStartedAtTs: null }, data: { modelCallStartedAtTs: startedAt, status: 'running', updatedAtTs: startedAt } });
    if (claimed.count !== 1) return dto((await owned(client, teacherId, taskId))!);
    const runVersion = task.version;
    try {
      const scope = { ...(request.period !== undefined ? { period: request.period } : {}),
        ...(request.teacherObservation !== undefined ? { teacherObservation: request.teacherObservation } : {}) };
      const initial = await options.context.execute({ teacherId, studentId: task.studentId, lessonIds: request.lessonIds, recordIds: request.recordIds, ...scope });
      if (!initial.ok) return await finishFailure(client, task, runVersion, attempt.id, initial.error);
      const frozen: StoredRequest = { ...request, initialEvidence: initial.value.evidence, windowStart: initial.value.windowStart, windowEnd: initial.value.windowEnd };
      const recordEvidence = initial.value.evidence.filter(item => item.type === 'record' || item.type === 'assessment');
      if (recordEvidence.some(item => !item.id?.trim() || !item.sourceVersion)) {
        return await finishEvidenceChanged(client, task, runVersion, attempt.id);
      }
      const references = recordEvidence.map(item => ({ id: item.id, type: item.type, sourceVersion: item.sourceVersion }));
      const freezeResult = await client.$transaction(async tx => {
        const current = await resolveFeedbackEvidence({ client: tx, teacherId, studentId: task.studentId,
          references, cipher, lock: true });
        if (!current.ok) return 'evidence_changed' as const;
        const frozenAt = await taskUpdatedAt(tx);
        if (!frozenAt) return 'clock_unavailable' as const;
        const frozenSaved = await tx.feedbackDraftTask.updateMany({ where: { id: task.id, teacherId, status: 'running', version: runVersion },
          data: { requestCiphertext: encryptJsonFieldValue(cipher, frozen), updatedAtTs: frozenAt } });
        return frozenSaved.count ? 'saved' as const : 'lost' as const;
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      if (freezeResult === 'clock_unavailable') return await finishFailure(client, task, runVersion, attempt.id, internalError('数据库可信时间不可用'));
      if (freezeResult === 'evidence_changed') return await finishEvidenceChanged(client, task, runVersion, attempt.id);
      if (freezeResult === 'lost') return dto((await owned(client, teacherId, task.id))!);
      const recordIds = request.recordIds ?? initial.value.evidence.map(item => item.id);
      const evidenceSelection = request.lessonIds !== undefined
        ? { lessonIds: request.lessonIds }
        : recordIds.length ? { recordIds } : {};
      const firstAttempt = task.attemptCount > 1
        ? await client.feedbackDraftAttempt.findFirst({ where: { taskId: task.id }, orderBy: { createdAtTs: 'asc' }, select: { id: true } })
        : attempt;
      const generated = await options.generator.execute({ teacherId, studentId: task.studentId, ...evidenceSelection, ...scope,
        tone: request.tone, classSize: request.classSize, parentType: request.parentType, focus: request.focus, observationNotes: request.observationNotes,
        runtime: { taskId: task.id, executionId: firstAttempt?.id ?? attempt.id, contextEpoch: 0,
          ...(task.attemptCount > 1 ? { resume: true } : {}) } });
      if (!generated.ok) return await finishFailure(client, task, runVersion, attempt.id, generated.error);
      const changed = initial.value.evidence.length !== generated.value.evidence.length || initial.value.evidence.some((item) => {
        const next = generated.value.evidence.find(candidate => candidate.id === item.id);
        return !next || next.sourceVersion !== item.sourceVersion;
      });
      if (changed) {
        return await finishEvidenceChanged(client, task, runVersion, attempt.id);
      }
      const draft = { title: request.title?.trim() || generated.value.title, content: request.content?.trim() || generated.value.content };
      const generation: FeedbackDraftGeneration = { lessonIds: generated.value.lessonIds, evidence: generated.value.evidence,
        windowStart: initial.value.windowStart, windowEnd: initial.value.windowEnd, rationale: generated.value.rationale,
        ...(request.teacherObservation?.trim() ? { teacherObservation: request.teacherObservation } : {}) };
      const endedAt = await databaseNow(client);
      if (!endedAt) return await finishFailure(client, task, runVersion, attempt.id, internalError('数据库可信时间不可用'));
      const finalized = await finalizeAttemptAndTask(client, task, runVersion, attempt.id,
        { status: 'succeeded', modelCallEndedAtTs: endedAt, updatedAtTs: endedAt, resultCiphertext: encryptJsonFieldValue(cipher, { draft, generation }) },
        { status: 'succeeded', retryable: false, draftCiphertext: encryptJsonFieldValue(cipher, draft), generationCiphertext: encryptJsonFieldValue(cipher, generation), errorCiphertext: null, version: { increment: 1 }, updatedAtTs: endedAt });
      if (!finalized) return dto((await owned(client, teacherId, task.id))!);
      return await saveGeneratedTask(client, (await owned(client, teacherId, task.id))!);
    } catch {
      return await finishFailure(client, task, runVersion, attempt.id, internalError('反馈生成暂未完成，请稍后重试'));
    }
  }

  async function finishFailure(client: Client, task: TaskRow, runVersion: number, attemptId: string, problem: CommonError): Promise<FeedbackDraftTaskData> {
    const failure = { message: problem.message, code: problem.code };
    const endedAt = await databaseNow(client);
    if (!endedAt) return dto((await owned(client, task.teacherId, task.id)) ?? task);
    const finalized = await finalizeAttemptAndTask(client, task, runVersion, attemptId,
      { status: 'failed', modelCallEndedAtTs: endedAt, updatedAtTs: endedAt, errorCiphertext: encryptJsonFieldValue(cipher, failure) },
      { status: 'failed', retryable: retryable(problem), errorCiphertext: encryptJsonFieldValue(cipher, failure), version: { increment: 1 }, updatedAtTs: endedAt });
    if (!finalized) return dto((await owned(client, task.teacherId, task.id))!);
    return dto((await owned(client, task.teacherId, task.id))!);
  }

  return {
    async savePrepared(input) {
      if (!input.clientRequestId?.trim() || input.clientRequestId.length > 128 || !input.title.trim() || !input.content.trim()) return err(validationError('请求编号、标题和正文不能为空'));
      const client = await getClient();
      const { generation, teacherId, evidenceChanged: alreadyChanged, ...raw } = input;
      const request: StoredRequest = { ...raw, autoSave: true };
      const hash = fingerprint(request);
      try {
        const prepared = await client.$transaction(async tx => {
          await options.writeGuard?.(tx);
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`feedback-draft:${teacherId}:${input.clientRequestId}`}))`;
          const existing = await tx.feedbackDraftTask.findUnique({ where: { teacherId_clientRequestId: { teacherId, clientRequestId: input.clientRequestId } } });
          if (existing) return { task: existing, replayed: true };
          if (!await tx.student.findFirst({ where: { id: input.studentId, teacherId }, select: { id: true } })) return null;
          const now = await databaseNow(tx);
          if (!now) throw new Error('TRUSTED_TIME_UNAVAILABLE');
          const admitted = input.revisionOfFeedbackId ? null : await resolveFeedbackEvidence({ client: tx, teacherId,
            studentId: input.studentId, references: generation.evidence, cipher, lock: true });
          const changed = alreadyChanged || admitted?.ok === false;
          const task = await tx.feedbackDraftTask.create({ data: { teacherId, studentId: input.studentId,
            clientRequestId: input.clientRequestId, requestFingerprint: hash, status: changed ? 'evidence_changed' : 'succeeded', attemptCount: 0,
            ...(changed ? { errorCiphertext: encryptJsonFieldValue(cipher, { code: 'EVIDENCE_CHANGED', message: '生成依据已变化，旧正文已保留供查看；请重新读取事实后成稿。' }) } : {}),
            requestCiphertext: encryptJsonFieldValue(cipher, request), draftCiphertext: encryptJsonFieldValue(cipher, { title: input.title, content: input.content }),
            generationCiphertext: encryptJsonFieldValue(cipher, generation), createdAtTs: now, updatedAtTs: now } });
          return { task, replayed: false };
        });
        if (!prepared) return err(notFound('学生不存在'));
        if (prepared.task.requestFingerprint !== hash) return err(versionConflict());
        return ok({ task: await saveGeneratedTask(client, prepared.task), replayed: prepared.replayed });
      } catch { return err(internalError('反馈正文暂未保存；请保留当前生成正文并重试'));
      }
    },
    async create(input) {
      const client = await getClient();
      if (!input.clientRequestId?.trim() || input.clientRequestId.length > 128) return err(validationError('clientRequestId 必填且不超过 128 个字符', 'clientRequestId'));
      if (!input.studentId?.trim()) return err(validationError('studentId 必填', 'studentId'));
      if (input.autoSave !== undefined && typeof input.autoSave !== 'boolean') return err(validationError('autoSave 必须是布尔值', 'autoSave'));
      const lessonIdsError = validateIdList(input.lessonIds, 'lessonIds');
      if (lessonIdsError) return err(lessonIdsError);
      const recordIdsError = validateIdList(input.recordIds, 'recordIds');
      if (recordIdsError) return err(recordIdsError);
      if (input.lessonIds !== undefined && input.recordIds !== undefined) return err(validationError('lessonIds 与 recordIds 不能同时提供'));
      const request: StoredRequest = { ...input,
        ...(input.lessonIds ? { lessonIds: input.lessonIds.map((value) => value.trim()) } : {}),
        ...(input.recordIds ? { recordIds: input.recordIds.map((value) => value.trim()) } : {}),
      };
      delete (request as { teacherId?: string }).teacherId;
      const hash = fingerprint(request);
      const student = await client.student.findFirst({ where: { id: input.studentId, teacherId: input.teacherId }, select: { id: true } });
      if (!student) return err(notFound('学生不存在'));
      try {
        const created = await client.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`feedback-draft:${input.teacherId}:${input.clientRequestId}`}))`;
          const existing = await tx.feedbackDraftTask.findUnique({ where: { teacherId_clientRequestId: { teacherId: input.teacherId, clientRequestId: input.clientRequestId } } }) as TaskRow | null;
          if (existing) return { task: existing, replayed: true };
          const now = await databaseNow(tx);
          if (!now) throw new Error('TRUSTED_TIME_UNAVAILABLE');
          const task = await tx.feedbackDraftTask.create({ data: { teacherId: input.teacherId, studentId: input.studentId, clientRequestId: input.clientRequestId,
          requestFingerprint: hash, requestCiphertext: encryptJsonFieldValue(cipher, request), draftCiphertext: encryptJsonFieldValue(cipher, { title: input.title ?? '', content: input.content ?? '' }), status: 'running', attemptCount: 1, createdAtTs: now, updatedAtTs: now } });
          await tx.feedbackDraftAttempt.create({ data: { taskId: task.id, teacherId: input.teacherId, clientRequestId: input.clientRequestId, requestFingerprint: hash, status: 'running', createdAtTs: now, updatedAtTs: now } });
          return { task: task as TaskRow, replayed: false };
        });
        if (created.replayed) {
          if (created.task.requestFingerprint !== hash) return err({ ...versionConflict(), message: '请求编号已用于另一份反馈草稿任务' });
          return ok({ task: dto(await reconcileStaleRunning(client, created.task)), replayed: true });
        }
        return ok({ task: await run(created.task.id, input.teacherId, input.clientRequestId), replayed: false });
      } catch {
        return err(internalError('创建反馈草稿任务失败'));
      }
    },
    async list(input) {
      const client = await getClient();
      const items = await client.feedbackDraftTask.findMany({ where: { teacherId: input.teacherId, savedFeedbackId: null, resultFeedbackId: null, ...(input.studentId ? { studentId: input.studentId } : {}) }, orderBy: { updatedAtTs: 'desc' } });
      return ok({ items: (await Promise.all(items.map(row => reconcileStaleRunning(client, row as TaskRow)))).map(dto) });
    },
    async get(input) {
      const client = await getClient(); const task = await owned(client, input.teacherId, input.taskId);
      // Saved reports and their evidence snapshots are durable history, but the
      // draft task is only an internal generation artifact. Do not expose its
      // original request or generation payload through a guessed task ID.
      return task && (!task.savedFeedbackId || decode<StoredRequest>(task.requestCiphertext)?.autoSave)
        ? ok(dto(await reconcileStaleRunning(client, task)))
        : err(notFound('反馈草稿任务不存在'));
    },
    async retry(input) {
      const client = await getClient();
      if (!input.clientRequestId?.trim() || input.clientRequestId.length > 128) return err(validationError('clientRequestId 必填且不超过 128 个字符', 'clientRequestId'));
      let task = await owned(client, input.teacherId, input.taskId);
      if (!task) return err(notFound('反馈草稿任务不存在'));
      task = await reconcileStaleRunning(client, task);
      if (decode<StoredRequest>(task.requestCiphertext)?.autoSave) {
        if (task.savedFeedbackId || task.resultFeedbackId) return ok({ task: dto(task), replayed: true });
        if (task.status === 'succeeded') {
          if (task.version !== input.expectedVersion) return err(versionConflict());
          // Persistence retries never create a model attempt or call the provider.
          return ok({ task: await saveGeneratedTask(client, task), replayed: false });
        }
      }
      const existing = await client.feedbackDraftAttempt.findUnique({ where: { taskId_clientRequestId: { taskId: task.id, clientRequestId: input.clientRequestId } } });
      if (existing) return ok({ task: dto(await reconcileStaleRunning(client, task)), replayed: true });
      if (task.version !== input.expectedVersion) return err(versionConflict());
      if (!(task.status === 'failed' && task.retryable) && task.status !== 'uncertain') return err(validationError('当前任务不可重试', 'status'));
      const fingerprintValue = fingerprint({ taskId: task.id, clientRequestId: input.clientRequestId });
      try {
        await client.$transaction(async (tx) => {
          const now = await databaseNow(tx);
          if (!now) throw new Error('TRUSTED_TIME_UNAVAILABLE');
          const claimed = await tx.feedbackDraftTask.updateMany({ where: { id: task.id, teacherId: input.teacherId, version: input.expectedVersion },
            data: { status: 'running', retryable: false, errorCiphertext: null, attemptCount: { increment: 1 }, version: { increment: 1 }, updatedAtTs: now } });
          if (claimed.count !== 1) throw new Error('VERSION_CONFLICT');
          await tx.feedbackDraftAttempt.create({ data: { taskId: task.id, teacherId: input.teacherId, clientRequestId: input.clientRequestId, requestFingerprint: fingerprintValue, status: 'running', createdAtTs: now, updatedAtTs: now } });
        });
      } catch (error) {
        if (error instanceof Error && error.message === 'TRUSTED_TIME_UNAVAILABLE') return err(internalError('数据库可信时间不可用'));
        const replay = await client.feedbackDraftAttempt.findUnique({ where: { taskId_clientRequestId: { taskId: task.id, clientRequestId: input.clientRequestId } } });
        if (replay) return ok({ task: dto((await owned(client, input.teacherId, task.id))!), replayed: true });
        return err(versionConflict());
      }
      return ok({ task: await run(task.id, input.teacherId, input.clientRequestId), replayed: false });
    },
    async updateDraft(input) {
      if (!input.title.trim() || !input.content.trim()) return err(validationError('title 和 content 均不能为空'));
      const client = await getClient(); const task = await owned(client, input.teacherId, input.taskId);
      if (!task) return err(notFound('反馈草稿任务不存在'));
      if (task.version !== input.expectedVersion) return err(versionConflict());
      if (task.status !== 'succeeded') return err(validationError('当前任务没有可编辑的生成草稿', 'status'));
      if (decode<StoredRequest>(task.requestCiphertext)?.autoSave && !task.retryable) return err(validationError('正在自动保存，请稍后回读草稿', 'status'));
      const now = await taskUpdatedAt(client);
      if (!now) return err(internalError('数据库可信时间不可用'));
      const updated = await client.feedbackDraftTask.updateMany({ where: { id: task.id, teacherId: input.teacherId, version: input.expectedVersion, status: 'succeeded', savedFeedbackId: null }, data: { draftCiphertext: encryptJsonFieldValue(cipher, { title: input.title, content: input.content }), version: { increment: 1 }, updatedAtTs: now } });
      if (!updated.count) return err(versionConflict());
      const refreshed = await owned(client, input.teacherId, input.taskId);
      return refreshed ? ok(dto(refreshed)) : err(notFound('反馈草稿任务不存在'));
    },
  };
}
