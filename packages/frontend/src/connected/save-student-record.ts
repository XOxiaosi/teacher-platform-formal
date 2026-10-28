import { apiRequest } from '../api/client';
import { listConversationTurns, type ConfirmationTurnDto } from '../api/conversations';
import { getStudentRecordSource, listStudentRecords } from '../api/students';
import { createTeachingConversation, getTeachingTask, resumeTeachingTask,
  type TeachingTaskDto, type TeachingTaskReceipt } from '../api/teaching-tasks';
import type { StudentRecordItem } from '../api/types';
import { readStudentRecordRequest, writeStudentRecordRequest, type StudentRecordRequest } from './student-record-request';

const message = '保存这名学生的教学记录';
const unsettled = '尚未核实记录保存结果，内容已保留。再次保存将继续核对本次记录。';
const running = new Set(['queued', 'running']);
export type StudentRecordPreparation = StudentRecordItem | { kind: 'confirmation'; turn: ConfirmationTurnDto };

const defaultApi = {
  createConversation: (...args: Parameters<typeof createTeachingConversation>) => createTeachingConversation(...args),
  send: (teacherId: string, request: StudentRecordRequest) => apiRequest<{
    task: TeachingTaskDto; receipt: TeachingTaskReceipt;
  }>('/teaching-tasks', { method: 'POST', teacherId, body: {
    conversationId: request.conversationId, clientRequestId: request.clientRequestId, message,
    recordIntent: { studentId: request.studentId, originalText: request.originalText },
  } }),
  getTask: (...args: Parameters<typeof getTeachingTask>) => getTeachingTask(...args),
  resume: (...args: Parameters<typeof resumeTeachingTask>) => resumeTeachingTask(...args),
  turns: (...args: Parameters<typeof listConversationTurns>) => listConversationTurns(...args),
  records: (...args: Parameters<typeof listStudentRecords>) => listStudentRecords(...args),
  source: (...args: Parameters<typeof getStudentRecordSource>) => getStudentRecordSource(...args),
};

/** A restricted record intent: no synthetic confirmation and no success inferred from assistant prose. */
export function createStudentRecordSaver(options: {
  isCurrentTeacher: (teacherId: string) => boolean;
  onProgress?: (text: string) => void;
  api?: typeof defaultApi;
  sleep?: () => Promise<void>;
  maxPolls?: number;
}) {
  const api = options.api ?? defaultApi;
  const sleep = options.sleep ?? (() => new Promise<void>(resolve => setTimeout(resolve, 1000)));
  const inflight = new Map<string, Promise<StudentRecordPreparation>>();
  const guard = (teacherId: string) => {
    if (!options.isCurrentTeacher(teacherId)) throw new Error('账号已切换，已停止读取此记录。请回到原账号核对。');
  };
  async function run(teacherId: string, studentId: string, originalText: string, allowResume = true): Promise<StudentRecordPreparation> {
    guard(teacherId);
    if (!originalText.trim() || originalText.length > 6000) throw new Error('请输入 1–6000 字的记录内容。');
    const previous = readStudentRecordRequest(teacherId, studentId);
    if (previous && previous.originalText !== originalText) throw new Error('上一条记录尚待核对，请先恢复原内容继续保存。');
    const request = previous ?? { teacherId, studentId, originalText, clientRequestId: crypto.randomUUID() };
    writeStudentRecordRequest(request);
    if (!request.conversationId) {
      const conversation = await api.createConversation(teacherId);
      guard(teacherId);
      request.conversationId = conversation.id;
      writeStudentRecordRequest(request);
    }
    let task: TeachingTaskDto;
    if (!request.taskId) {
      options.onProgress?.('正在整理记录，内容清楚后直接保存…');
      const received = await api.send(teacherId, request);
      guard(teacherId);
      if (received.receipt?.clientRequestId !== request.clientRequestId || !received.receipt.executionId
        || !received.receipt.userTurnId || !Number.isFinite(Date.parse(received.receipt.receivedAt))
        || received.task?.conversationId !== request.conversationId || !received.task.id) throw new Error(unsettled);
      request.taskId = received.task.id;
      request.executionId = received.receipt.executionId;
      writeStudentRecordRequest(request);
      task = received.task;
    } else {
      task = (await api.getTask(teacherId, request.taskId)).task;
      guard(teacherId);
      if (task.id !== request.taskId || task.conversationId !== request.conversationId) throw new Error(unsettled);
    }
    for (let poll = 0; running.has(task.status) && poll < (options.maxPolls ?? 180); poll++) {
      guard(teacherId);
      options.onProgress?.('正在整理记录，内容清楚后直接保存…');
      await sleep();
      guard(teacherId);
      task = (await api.getTask(teacherId, request.taskId!)).task;
      guard(teacherId);
    }
    if (task.id !== request.taskId || task.conversationId !== request.conversationId) throw new Error(unsettled);
    if (running.has(task.status)) throw new Error('记录仍在处理中，内容已保留。稍后再次保存可继续核对。');
    options.onProgress?.('正在核对已保存的记录…');
    const ids = new Set<string>();
    const proposals = new Map<string, ConfirmationTurnDto>();
    const receipts = new Map<string, string[]>();
    let before: string | undefined;
    const seen = new Set<string>();
    do {
      const page = await api.turns(teacherId, request.conversationId!, { limit: 50, ...(before ? { before } : {}) });
      guard(teacherId);
      for (const turn of page.items) {
        if (turn.conversationId !== request.conversationId) throw new Error(unsettled);
        if (turn.kind === 'confirmation' && turn.actionName === 'assistant.intent'
          && turn.parameterSummary.toolName === 'students.records.capture.prepare'
          && turn.parameterSummary.taskId === request.taskId) proposals.set(turn.actionId, turn);
        if (turn.kind === 'tool' && turn.status === 'success' && turn.eventKind === 'pending_action_confirmation_result'
          && turn.toolName === 'confirmation.result' && typeof turn.inputSummary.pendingActionId === 'string') {
          receipts.set(turn.inputSummary.pendingActionId, turn.references.filter(ref => String(ref.type) === 'StudentRecord').map(ref => ref.id));
        }
        if (turn.taskId !== request.taskId || turn.kind !== 'tool' || turn.status !== 'success'
          || turn.eventKind !== 'agent_auto_save_result' || !turn.executionId
          || turn.toolName !== 'students.records.capture.prepare') continue;
        for (const reference of turn.references) if (String(reference.type) === 'StudentRecord') ids.add(reference.id);
      }
      before = page.previousCursor ?? undefined;
      if (before && seen.has(before)) throw new Error(unsettled);
      if (before) seen.add(before);
    } while (before);
    const current = request.pendingActionId ? proposals.get(request.pendingActionId)
      : proposals.size === 1 ? [...proposals.values()][0] : undefined;
    if (current) {
      request.pendingActionId = current.actionId;
      writeStudentRecordRequest(request);
      if (current.status !== 'consumed') return { kind: 'confirmation', turn: current };
      for (const id of receipts.get(current.actionId) ?? []) ids.add(id);
    }
    if (ids.size === 0 && previous?.taskId && allowResume && task.canResume && task.status === 'failed') {
      // A failed execution can already have persisted a record: inspect receipts before resuming.
      const resumed = (await api.resume(teacherId, task)).task;
      guard(teacherId);
      if (resumed.id !== request.taskId || resumed.conversationId !== request.conversationId) throw new Error(unsettled);
      request.executionId = resumed.currentExecutionId ?? request.executionId;
      writeStudentRecordRequest(request);
      return run(teacherId, studentId, originalText, false);
    }
    if (ids.size !== 1) throw new Error(task.lastError?.message || unsettled);
    const recordId = [...ids][0];
    let saved: StudentRecordItem | undefined;
    for (let page = 1; ; page++) {
      const result = await api.records(teacherId, studentId, { page, pageSize: 100 });
      guard(teacherId);
      saved = result.items.find(record => record.id === recordId);
      if (saved || page * 100 >= result.total || !result.items.length) break;
    }
    if (!saved || saved.teacherId !== teacherId || saved.studentId !== studentId
      || saved.reviewStatus !== 'confirmed' || saved.visibility !== 'internal_only') throw new Error(unsettled);
    const source = await api.source(teacherId, studentId, recordId);
    guard(teacherId);
    if (source.recordId !== recordId || source.state !== 'available' || source.source?.rawText !== originalText) throw new Error(unsettled);
    request.recordId = recordId;
    writeStudentRecordRequest(request);
    return saved;
  }
  return async (teacherId: string, studentId: string, originalText: string): Promise<StudentRecordPreparation> => {
    const key = JSON.stringify([teacherId, studentId, originalText]);
    const existing = inflight.get(key);
    if (existing) return existing;
    const promise = run(teacherId, studentId, originalText).finally(() => inflight.delete(key));
    inflight.set(key, promise);
    return promise;
  };
}
