import { AccountDeactivation } from '../components/AccountDeactivation';
import { DataImportPanel } from '../components/DataImportPanel';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAuth } from '../app/teacher-context';
import { createPayment } from '../api/payments';
import { confirmLessonStatusCorrection, prepareLessonStatusCorrection } from '../api/lesson-status-corrections';
import { updateStudentProfile } from '../api/students';
import type { FeedbackDraftTask } from '../contracts/feedback-draft';
import {
  createFeedback,
  changeFeedbackStatus,
  getFeedbackHistory,
  createFeedbackDraftTask,
  getFeedbackDraftTask,
  getFeedbackSnapshot,
  listFeedbackDraftTasks,
  retryFeedbackDraftTask,
  deleteFeedbackDraft,
  reviseFeedbackDraft,
  updateFeedbackDraftTask,
} from '../api/feedback';
import { Dialog, Shell } from '../preview/Chrome';
import { Confirm, type PreviewActions, type Toast } from '../preview/PreviewApp';
import { TodayPage } from '../preview/Today';
import { DailyWorkspace } from './DailyWorkspace';
import { StudentPages } from '../preview/Students';
import { StudentExcelImport } from './student-excel/StudentExcelImport';
import { Workflows } from '../preview/Workflows';
import { commitAction } from '../preview/action-result';
import { scheduleFromRule } from '../preview/recurrence';
import { loadWorkspace, schedulingCommand, workspaceCommand, type WorkspaceSnapshot } from './workspace-api';
import '../preview/preview.css';
import './connected.css';
import { DesktopAppSettings } from './DesktopAppSettings';
import { AccountProfile } from './AccountProfile';
import { SupportFeedback } from './SupportFeedback';
import { SupportFeedbackEntry } from './SupportFeedbackEntry';
import { TeachingContentPage, isTeachingContentSection } from './TeachingContentPage';
import { CollaborationPanel } from './teaching-content/CollaborationPanel';
import { TeachingPreferences as ConnectedTeachingPreferences } from './TeachingPreferences';
import { WechatConnection } from './WechatConnection';
import { CaptureInbox } from './captures/CaptureInbox';
import { StudentRecordPanel } from './student-records/StudentRecordPanel';
import { CommunicationPanel } from './student-records/CommunicationPanel';
import { StudentLedgerReadback } from './student-ledger/StudentLedgerReadback';
import { StudentTimelineReadback } from './student-timeline/StudentTimelineReadback';
import { LessonCompletion } from './LessonCompletion';
import type { LessonCompletionAttendance } from './LessonCompletion';
import type { Schedule } from '../preview/data';
import { getTeachingRuntimeAvailability } from '../api/teaching-tasks';
import { AssistantWorkspace } from './assistant';
import { createTeachingTaskTransport } from './assistant/teaching-task-transport';
import {
  beginPendingPaymentRequest,
  clearPendingPaymentRequest,
  readPendingPaymentRequest,
} from './payments/pending-payment';

const routeParts = () => location.hash.replace(/^#\/?/, '').split('?')[0].split('/').filter(Boolean);

function feedbackPageName(route: string[]): string {
  const page = route[0] || 'today';
  if (page === 'today') return '工作台';
  if (page === 'agent' || page === 'ai') return '教学助手';
  if (page === 'schedule' || page === 'schedules') return '课程排期';
  if (page === 'finance') return '缴费课时';
  if (page === 'feedback') return '家长反馈';
  if (page === 'daily-review') return '每日回顾';
  if (page === 'captures') return '材料核对';
  if (page === 'students') return '学生档案';
  if (page === 'resources') return '教学资料';
  if (page === 'assessments') return '测评分析';
  if (page === 'results') return '教学成果';
  if (page === 'settings') {
    const settingsLabels: Record<string, string> = { collaboration: '助教协作',
      account: '个人资料',
      studio: '工作室设置',
      models: '工作室设置',
      wechat: '微信连接',
      privacy: '数据与隐私',
      desktop: '设备与应用',
    };
    return settingsLabels[route[1] ?? ''] ?? '设置';
  }
  return '工作台';
}

export function ConnectedWorkspace() {
  const auth = useAuth();
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot | null>(null);
  const snapshotRef = useRef(snapshot); snapshotRef.current = snapshot;
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false); const busyRef = useRef(false);
  const [quietBusy, setQuietBusy] = useState(false);
  const [ui, setUi] = useState<Record<string, unknown>>({});
  const [route, setRoute] = useState(routeParts);
  const [dialog, setDialog] = useState<{ title: string; body: ReactNode } | null>(null);
  const [excelOpen, setExcelOpen] = useState(false);
  const [excelBusy, setExcelBusy] = useState(false);
  const [completionSchedule, setCompletionSchedule] = useState<Schedule | null>(null);
  const [notice, setNotice] = useState<Toast>(null);
  const [teachingRuntimeAvailability, setTeachingRuntimeAvailability] = useState<'available' | 'unavailable' | 'test_only'>('unavailable');
  const [runtimeCheckState, setRuntimeCheckState] = useState<'checking' | 'ready' | 'error'>('checking');
  const runtimeCheckSequence = useRef(0);
  const assistantTransport = useMemo(
    () => createTeachingTaskTransport({ runtimeAvailability: teachingRuntimeAvailability }),
    [teachingRuntimeAvailability],
  );
  const alive = useRef(true); const keys = useRef(new Map<string, string>());
  const teacherIdRef = useRef(auth.teacherId); teacherIdRef.current = auth.teacherId;
  const generation = useRef(0);
  const needsRefresh = useRef(false);
  const toast = (text: string, kind: 'warn' | 'ok' = 'ok') => { if (alive.current) setNotice({ text, kind }); };
  const close = () => { if (!busyRef.current) setDialog(null); };
  const open = (title: string, body: ReactNode) => setDialog({ title, body });
  function refreshRuntime() {
    const sequence = ++runtimeCheckSequence.current;
    setTeachingRuntimeAvailability('unavailable');
    setRuntimeCheckState('checking');
    void getTeachingRuntimeAvailability(auth.teacherId!).then((result) => {
      if (alive.current && sequence === runtimeCheckSequence.current) {
        setTeachingRuntimeAvailability(result.runtimeAvailability);
        setRuntimeCheckState('ready');
      }
    }).catch(() => {
      if (alive.current && sequence === runtimeCheckSequence.current) setRuntimeCheckState('error');
    });
  }
  async function reload() {
    const current = ++generation.current;
    try {
      const next = await loadWorkspace(auth.teacherId!);
      if (alive.current && current === generation.current) { setSnapshot(next); setError(''); needsRefresh.current = false; }
    } catch (failure) {
      if (alive.current && current === generation.current && failure instanceof Error && 'code' in failure && failure.code === 'WORKSPACE_IDENTITY_CHANGED') {
        setSnapshot(null); setDialog(null); void auth.refresh();
      }
      throw failure;
    }
  }
  useEffect(() => {
    alive.current = true;
    void reload().catch((e: unknown) => { if (alive.current) setError(e instanceof Error ? e.message : '资料加载失败'); });
    refreshRuntime();
    return () => { alive.current = false; generation.current += 1; runtimeCheckSequence.current += 1; };
  }, [auth.teacherId]);
  useEffect(() => {
    const onRoute = () => { setRoute(routeParts()); if (!busyRef.current) setDialog(null); };
    addEventListener('hashchange', onRoute);
    if (!location.hash) location.hash = '#/today';
    return () => removeEventListener('hashchange', onRoute);
  }, []);
  const requestKey = (intent: string) => { if (!keys.current.has(intent)) keys.current.set(intent, crypto.randomUUID()); return keys.current.get(intent)!; };
  async function transaction(work: () => Promise<unknown>, refresh = true, allowStale = false, quiet = false) {
    if (busyRef.current) throw new Error('正在保存，请勿重复提交。');
    if (!allowStale && needsRefresh.current) throw new Error('请先点击“刷新资料”核对已保存的操作，再继续修改。');
    busyRef.current = true; setQuietBusy(quiet); setBusy(true); setNotice(null);
    try {
      const value = await work();
      if (refresh) {
        try { await reload(); }
        catch { needsRefresh.current = true; if (alive.current) setError('操作已保存，但最新资料加载失败。请刷新资料核对，不要重复登记。'); }
      }
      return value;
    } finally { busyRef.current = false; if (alive.current) setBusy(false); }
  }
  async function command(operation: string, body: Record<string, unknown>, scheduling = false, quiet = false) {
    const intent = JSON.stringify({ operation, body });
    await transaction(async () => {
      const payload = { ...body, clientRequestId: requestKey(intent) };
      const result = await (scheduling ? schedulingCommand({ ...payload, kind: operation }) : workspaceCommand(operation, payload));
      keys.current.delete(intent);
      return result;
    }, true, false, quiet);
  }
  const retry = () => { if (!busyRef.current) void transaction(reload, false, true).catch((e: unknown) => setError(e instanceof Error ? e.message : '资料加载失败')); };
  async function refreshFeedbacks() {
    if (!alive.current || teacherIdRef.current !== auth.teacherId) return;
    try { await reload(); }
    catch { if (alive.current && teacherIdRef.current === auth.teacherId) setError('反馈最新资料加载失败，请刷新资料核对已保存草稿。'); }
  }
  async function draftOperation<T extends FeedbackDraftTask | { task: FeedbackDraftTask }>(work: () => Promise<T>): Promise<T> {
    try { return await work(); }
    finally { await refreshFeedbacks(); }
  }
  if (!snapshot) return <main className="connected-load"><h1>教师工作室</h1>{error ? <><p role="alert">{error}</p><button className="button primary" onClick={retry} disabled={busy}>重新加载</button><button className="button secondary" onClick={() => void auth.logout()}>退出登录</button></> : <p role="status">正在加载你的工作资料…</p>}</main>;
  const actions: PreviewActions = {
    connected: true, data: snapshot.data, ui, setUi, open, close, toast,
    pendingPayment: readPendingPaymentRequest(auth.teacherId!)?.payment,
    setData: () => { throw new Error('该操作尚未连接，请勿重复提交。'); },
    saveStudent: async (name, grade, id, unitPriceCents) => {
      if (id) await transaction(() => updateStudentProfile(auth.teacherId!, id, { expectedUpdatedAt: snapshotRef.current!.studentVersions[id], changes: { name, grade, ...(unitPriceCents !== undefined ? { unitPriceCents } : {}) } }));
      else await command('students', { name, grade, ...(unitPriceCents !== undefined ? { unitPriceCents } : {}) }, false, true);
    },
    saveStudentPrice: (id, unitPriceCents) => transaction(() => updateStudentProfile(auth.teacherId!, id, { expectedUpdatedAt: snapshotRef.current!.studentVersions[id], changes: { unitPriceCents } })).then(() => undefined),
    saveMemo: (text) => command('memos', { text }),
    toggleMemo: (id, done) => command('memo-status', { id, done, expectedUpdatedAt: snapshotRef.current!.memoVersions[id] }),
    refreshFeedbacks,
    ...(typeof createFeedbackDraftTask === 'function' && { createFeedbackDraftTask: (input: Parameters<typeof createFeedbackDraftTask>[1]) => draftOperation(() => createFeedbackDraftTask(auth.teacherId!, input)) }),
    ...(typeof listFeedbackDraftTasks === 'function' && { listFeedbackDraftTasks: async () => (await listFeedbackDraftTasks(auth.teacherId!)).items }),
    ...(typeof getFeedbackDraftTask === 'function' && { getFeedbackDraftTask: (taskId: string) => getFeedbackDraftTask(auth.teacherId!, taskId) }),
    ...(typeof retryFeedbackDraftTask === 'function' && { retryFeedbackDraftTask: (taskId: string, input: Parameters<typeof retryFeedbackDraftTask>[2]) => draftOperation(() => retryFeedbackDraftTask(auth.teacherId!, taskId, input)) }),
    ...(typeof updateFeedbackDraftTask === 'function' && { updateFeedbackDraftTask: (taskId: string, input: Parameters<typeof updateFeedbackDraftTask>[2]) => updateFeedbackDraftTask(auth.teacherId!, taskId, input) }),
    viewFeedbackSnapshot: (feedbackId) => getFeedbackSnapshot(auth.teacherId!, feedbackId),
    viewFeedbackHistory: (feedbackId, page) => getFeedbackHistory(auth.teacherId!, feedbackId, page),
    changeFeedbackStatus: async (feedback, status, sentAt) => {
      const expectedUpdatedAt = feedback.version;
      if (!expectedUpdatedAt) throw new Error('反馈版本缺失，请刷新资料后重试。');
      const intent = JSON.stringify({ feedbackId: feedback.id, expectedUpdatedAt, status, sentAt });
      await transaction(async () => {
        await changeFeedbackStatus(auth.teacherId!, feedback.id, { clientRequestId: requestKey(intent), expectedUpdatedAt, status, ...(sentAt && { sentAt }) });
        keys.current.delete(intent);
      });
    },
    deleteFeedback: async (feedback) => {
      const expectedUpdatedAt = feedback.version;
      if (!expectedUpdatedAt) throw new Error('反馈版本缺失，请刷新后重试。');
      const intent = `feedback-delete:${feedback.id}:${expectedUpdatedAt}`;
      await transaction(async () => {
        await deleteFeedbackDraft(auth.teacherId!, feedback.id, { clientRequestId: requestKey(intent), expectedUpdatedAt });
        keys.current.delete(intent);
      });
    },
    saveFeedback: async ({ id, studentId, title, content, lessonId, evidence, windowStart, windowEnd, generationTaskId, expectedUpdatedAt: originalVersion }) => {
      if (id) {
        const expectedUpdatedAt = originalVersion ?? snapshotRef.current!.feedbackVersions[id];
        const intent = `feedback-revise:${JSON.stringify({ id, expectedUpdatedAt, title, content })}`;
        await transaction(async () => {
          const result = await reviseFeedbackDraft(auth.teacherId!, id, { clientRequestId: requestKey(intent), expectedUpdatedAt, title, content });
          if (!result.saved) throw new Error(result.error?.message || '修改正文已保留，但尚未保存，请在反馈库重试。');
          keys.current.delete(intent);
        });
        return;
      }
      const intent = `feedback:${JSON.stringify({ studentId, lessonId, title, content, evidence, windowStart, windowEnd, generationTaskId })}`;
      await transaction(async () => {
        const result = await createFeedback(auth.teacherId!, generationTaskId
          ? { studentId, title, content, generationTaskId, clientRequestId: requestKey(intent) }
          : { studentId, title, content, lessonId, evidence, windowStart, windowEnd, clientRequestId: requestKey(intent) });
        keys.current.delete(intent);
        return result;
      });
    },
    savePreferences: (changes) => command('preferences', { changes, expectedUpdatedAt: snapshotRef.current!.preferenceVersion }),
    addPayment: async (payment) => {
      const body = { studentId: payment.studentId, amount: payment.amount, lessonCount: payment.lessons, paidAt: `${payment.date}T12:00:00+08:00` };
      const { clientRequestId } = beginPendingPaymentRequest(auth.teacherId!, payment);
      await transaction(async () => {
        const result = await createPayment(auth.teacherId!, { ...body, clientRequestId });
        // Keep the key through errors, closing, navigation, and remounts. A server receipt alone resolves it.
        clearPendingPaymentRequest(auth.teacherId!, clientRequestId);
        return result;
      });
    },
    prepareLessonStatusCorrection: async (request) => prepareLessonStatusCorrection(request),
    confirmLessonStatusCorrection: async (confirmationId) => {
      const intent = `lesson-status-correction:${confirmationId}`;
      const result = await transaction(() => confirmLessonStatusCorrection(confirmationId)) as Awaited<ReturnType<typeof confirmLessonStatusCorrection>>;
      keys.current.delete(intent);
      return result.confirmation;
    },
    saveCompletedSchedule: (schedule, attendance) => command('save-completed-schedule', { schedule, attendance }, true),
    saveSchedule: (schedule) => {
      const current = snapshotRef.current!.data;
      const rule = current.recurrenceRules.find((item) => item.id === schedule.recurrenceRuleId);
      const before = current.schedules.find((item) => item.id === schedule.id) || (rule && schedule.recurrenceDay ? scheduleFromRule(rule, schedule.recurrenceDay) : undefined);
      return command(before?.status === '已取消' && schedule.status === '已排期' ? 'restore' : 'save-schedule', { schedule, before }, true);
    },
    complete: (id, planned) => {
      const target = planned || snapshotRef.current!.data.schedules.find((item) => item.id === id);
      if (!target) return toast('课程未找到，请刷新排课后重试。', 'warn');
      close();
      setCompletionSchedule(target);
    },
    cancelSchedule: (id, planned) => command('cancel', { before: planned || snapshotRef.current!.data.schedules.find((item) => item.id === id) }, true),
    deleteCompletedSchedule: async (schedule) => {
      const expectedUpdatedAt = schedule.version ?? schedule.updatedAt;
      if (!expectedUpdatedAt) throw new Error('课程版本缺失，请刷新课程后重试。');
      const intent = `delete-completed:${schedule.id}:${expectedUpdatedAt}`;
      return await transaction(async () => {
        const result = await schedulingCommand({ kind: 'delete-completed', before: { id: schedule.id, version: expectedUpdatedAt }, clientRequestId: requestKey(intent) }) as { summary?: unknown };
        if (typeof result.summary !== 'string') throw new Error('删除回执无法读取，请使用同一请求重试。');
        keys.current.delete(intent);
        return result.summary;
      }) as string;
    },
    editCompletedSchedule: (before, after) => command('edit-completed', { before, schedule: after }, true),
    saveRule: (rule) => command('save-rule', { rule }, true),
    replaceRuleFrom: (ruleId, from, rule) => command('replace-rule', { ruleId, from, rule, expectedUpdatedAt: snapshotRef.current!.data.recurrenceRules.find((item) => item.id === ruleId)?.updatedAt }, true),
    endRuleBefore: (ruleId, from, expectedUpdatedAt) => command('end-rule', { ruleId, from, expectedUpdatedAt: expectedUpdatedAt ?? snapshotRef.current!.data.recurrenceRules.find((item) => item.id === ruleId)?.updatedAt }, true),
    setRuleEnabled: (ruleId, enabled) => command('set-rule-enabled', { ruleId, enabled, expectedUpdatedAt: snapshotRef.current!.data.recurrenceRules.find((item) => item.id === ruleId)?.updatedAt }, true),
  };
  const page = route[0] || 'today';
  const normalized = page === 'schedule' ? 'schedules' : page === 'ai' ? 'agent' : page;
  const resultLink = page === 'results' ? new URLSearchParams(location.hash.split('?')[1] ?? '') : null;
  const resultVersion = Number(resultLink?.get('version'));
  const content = isTeachingContentSection(page) ? <TeachingContentPage section={page} teacherId={auth.teacherId!} students={snapshot.data.students} initialStudentId={route[1]} initialDocumentId={resultLink?.get('documentId') || undefined} initialDocumentVersion={Number.isSafeInteger(resultVersion) && resultVersion > 0 ? resultVersion : undefined} /> : page === 'daily-review' ? <DailyWorkspace teacherId={auth.teacherId!} data={snapshot.data} onChanged={reload} /> : page === 'captures' ? <CaptureInbox key={auth.teacherId} teacherId={auth.teacherId!} onRecordsChanged={reload} students={snapshot.data.students} /> : page === 'students' ? <StudentPages actions={actions} studentId={route[1]} importPanel={<StudentExcelImport key={auth.teacherId!} teacherId={auth.teacherId!} onImported={reload} />} communicationPanel={(studentId) => <CommunicationPanel teacherId={auth.teacherId!} studentId={studentId} refreshToken={snapshot} onRecordsChanged={reload} />} recordPanel={(studentId) => <StudentRecordPanel teacherId={auth.teacherId!} studentId={studentId} refreshToken={snapshot} onRecordsChanged={reload} />} timelinePanel={(studentId) => <StudentTimelineReadback teacherId={auth.teacherId!} studentId={studentId} refreshToken={snapshot} />} ledgerPanel={(studentId) => <StudentLedgerReadback teacherId={auth.teacherId!} studentId={studentId} refreshToken={snapshot} onLedgerChanged={reload} />} /> : ['agent', 'schedules', 'finance', 'feedback', 'settings'].includes(normalized) ? <Workflows page={normalized} actions={actions} assistantContent={<AssistantWorkspace teacherId={auth.teacherId!} transport={assistantTransport} presentationMode="formal" onWorkspaceRefresh={reload} onExcelOpen={() => setExcelOpen(true)} runtimeCheckState={runtimeCheckState} onRuntimeRefresh={refreshRuntime} />} wechatSettings={<WechatConnection key={auth.teacherId} embedded />} dataImport={<DataImportPanel onImported={reload} />} accountDeactivation={<AccountDeactivation key={auth.teacherId} ownerKey={auth.teacherId!} />} connectedTeachingPreferences={<ConnectedTeachingPreferences />} connectedSupportFeedback={<SupportFeedback actions={actions} />} desktopSettings={<DesktopAppSettings />} collaborationSettings={<CollaborationPanel key={auth.teacherId} teacherId={auth.teacherId!} students={snapshot.data.students} />} accountProfile={<AccountProfile onSaved={auth.syncDisplayNameFromSavedProfile} />} /> : <TodayPage actions={actions} excelUpload={<button type="button" className="button secondary" onClick={() => setExcelOpen(true)}>＋ 导入 Excel</button>} />;
  return <><div inert={busy || undefined} aria-busy={busy}>
    <Shell headerActions={<><SupportFeedbackEntry pageName={feedbackPageName(route)} actions={actions} /></>} page={normalized} studioName={snapshot.data.studioName} displayName={auth.displayName || '教师'} accountActions={<><a className="button secondary small" href="#/settings/account">个人资料</a><a className="button secondary small" href="#/captures">待核对材料</a><span>{auth.email}</span><button className="button secondary small" onClick={retry}>刷新资料</button><button className="button secondary small" onClick={() => void auth.logout()}>退出登录</button></>}>
      {(error || auth.error) && <div className="connected-error" role="alert">{error || auth.error}</div>}{content}
    </Shell>{dialog && <Dialog title={dialog.title} onClose={close} disabled={busy}>{dialog.body}</Dialog>}
  </div>{excelOpen && <Dialog title="导入 Excel 表格" closeDisabled={excelBusy} onClose={() => setExcelOpen(false)}><StudentExcelImport key={auth.teacherId!} teacherId={auth.teacherId!} onImported={reload} onBusyChange={setExcelBusy} onViewStudents={() => setExcelOpen(false)} /></Dialog>}{completionSchedule && <LessonCompletion teacherId={auth.teacherId!} schedule={completionSchedule} students={snapshot.data.students} onClose={() => setCompletionSchedule(null)} onConfirm={async (attendance: LessonCompletionAttendance[]) => {
    const expectedUpdatedAt = completionSchedule.version ?? completionSchedule.updatedAt;
    if (!expectedUpdatedAt) throw new Error('课程版本缺失，请刷新排课后重试。');
    await command('complete', { before: completionSchedule, expectedUpdatedAt, attendance }, true);
  }} />}{busy && <div className={quietBusy ? 'connected-busy connected-busy-quiet' : 'connected-busy'} role="status">正在处理，请稍候…</div>}{notice && <div className={`preview-toast ${notice.kind}`} role="status"><span>{notice.text}</span><button aria-label="关闭消息" onClick={() => setNotice(null)}>×</button></div>}</>;
}
