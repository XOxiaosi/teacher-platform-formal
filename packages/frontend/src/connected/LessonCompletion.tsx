import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { getStudentBalance } from '../api/students';
import type { LessonBalance } from '../api/types';
import type { Schedule, Student } from '../preview/data';
import { Dialog } from '../preview/Chrome';
import './lesson-completion.css';

export interface LessonCompletionAttendance {
  studentId: string;
  status: 'attended' | 'absent';
  deductionUnits: number;
  expectedBalance: number;
}

type Choice = { status: 'attended' | 'absent' | null; units: string };
type ReadbackStatus = 'idle' | 'pending' | 'verified' | 'mismatch' | 'failed';

export function LessonCompletion({
  teacherId,
  schedule,
  students,
  onClose,
  onConfirm,
}: {
  teacherId: string;
  schedule: Schedule;
  students: Student[];
  onClose: () => void;
  onConfirm: (attendance: LessonCompletionAttendance[]) => Promise<void>;
}) {
  const participants = useMemo(() => schedule.participants.map((studentId) => students.find((student) => student.id === studentId)), [schedule.participants, students]);
  const [balances, setBalances] = useState<Record<string, LessonBalance>>({});
  const [choices, setChoices] = useState<Record<string, Choice>>(() => Object.fromEntries(schedule.participants.map((id) => [id, { status: null, units: '' }])));
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveCommitted, setSaveCommitted] = useState(false);
  const [committedBalances, setCommittedBalances] = useState<Record<string, number> | null>(null);
  const [committedAttendance, setCommittedAttendance] = useState<Record<string, LessonCompletionAttendance> | null>(null);
  const [readbackStatus, setReadbackStatus] = useState<ReadbackStatus>('idle');
  const [loadError, setLoadError] = useState('');
  const [saveError, setSaveError] = useState('');

  async function readBalances(isRefresh = false, expectedAfter?: Record<string, number>): Promise<boolean> {
    const isCommittedRead = saveCommitted || expectedAfter !== undefined;
    setLoadError('');
    if (isRefresh) {
      setRefreshing(true);
      if (isCommittedRead) setReadbackStatus('pending');
    } else setLoading(true);
    try {
      const entries = await Promise.all(schedule.participants.map(async (studentId) => [studentId, await getStudentBalance(teacherId, studentId)] as const));
      const nextBalances = Object.fromEntries(entries);
      setBalances(nextBalances);
      if (expectedAfter && entries.some(([studentId, balance]) => balance.remaining !== expectedAfter[studentId])) {
        setReadbackStatus('mismatch');
        setLoadError('余额回读与确认预览不一致。');
        return false;
      }
      if (isCommittedRead) setReadbackStatus('verified');
      return true;
    } catch (caught) {
      setLoadError(caught instanceof Error ? caught.message : '余额读取失败，请重试。');
      if (isCommittedRead) setReadbackStatus('failed');
      return false;
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }

  useEffect(() => { void readBalances(); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [teacherId, schedule.id, schedule.version, schedule.updatedAt]);

  const incomplete = schedule.participants.some((id) => {
    const choice = choices[id];
    if (!choice?.status) return true;
    if (choice.status === 'absent') return false;
    return choice.units.trim() === '' || !/^\d+$/.test(choice.units) || !Number.isSafeInteger(Number(choice.units));
  });
  const overBalance = schedule.participants.some((id) => {
    const choice = choices[id]; const balance = balances[id];
    return choice?.status === 'attended' && choice.units !== '' && Number.isSafeInteger(Number(choice.units)) && !!balance && Number(choice.units) > balance.remaining;
  });
  const ready = !loading && !loadError && participants.every(Boolean) && schedule.participants.every((id) => balances[id] !== undefined);
  const readbackVerified = readbackStatus === 'verified';

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready || incomplete || overBalance || saving || saveCommitted) return;
    const attendance: LessonCompletionAttendance[] = schedule.participants.map((studentId) => {
      const choice = choices[studentId]!;
      return {
        studentId,
        status: choice.status!,
        deductionUnits: choice.status === 'attended' ? Number(choice.units) : 0,
        expectedBalance: balances[studentId]!.remaining,
      };
    });
    const expectedAfter = Object.fromEntries(attendance.map((item) => [item.studentId, item.expectedBalance - item.deductionUnits]));
    setSaving(true);
    setSaveError('');
    try {
      await onConfirm(attendance);
      setSaveCommitted(true);
      setCommittedBalances(expectedAfter);
      setCommittedAttendance(Object.fromEntries(attendance.map((item) => [item.studentId, item])));
      setReadbackStatus('pending');
      await readBalances(true, expectedAfter);
    } catch (caught) {
      setSaveError(caught instanceof Error ? caught.message : '完课未确认，请核对课程和余额后重试。');
    } finally {
      setSaving(false);
    }
  }

  return <Dialog title="核对出勤与课时" onClose={onClose} disabled={saving}>
    <form className="lesson-completion" onSubmit={(event) => void submit(event)}>
      <p className="dialog-copy">{schedule.day}　{schedule.start}–{schedule.end}　{schedule.format} · {participants.filter(Boolean).length} 人</p>
      <p className="lesson-completion__rule">请逐人确认出勤，并明确填写本次扣课次数。平台不会按课程时长换算。</p>
      {loadError && !saveCommitted && <p role="alert" className="lesson-completion__error">余额暂未读取：{loadError}</p>}
      {saveCommitted && readbackStatus === 'mismatch' && <p role="alert" className="lesson-completion__error">完课已保存，但余额回读与确认预览不一致。请核对课时流水；不要再次确认。</p>}
      {saveCommitted && readbackStatus === 'failed' && <p role="alert" className="lesson-completion__error">完课已保存，但余额回读失败。请重新读取余额并核对课时流水；不要再次确认。</p>}
      {saveCommitted && readbackStatus === 'pending' && <p role="status">完课已提交，正在回读保存后余额；不要重复提交。</p>}
      {saveError && <p role="alert" className="lesson-completion__error">{saveError}</p>}
      {!participants.every(Boolean) && <p role="alert" className="lesson-completion__error">课程参与学生资料不完整，请刷新排课后重试。</p>}
      <div className="lesson-completion__rows">
        {schedule.participants.map((studentId) => {
          const student = students.find((item) => item.id === studentId);
          const choice = choices[studentId] ?? { status: null, units: '' };
          const balance = balances[studentId];
          const units = choice.status === 'attended' && /^\d+$/.test(choice.units) ? Number(choice.units) : 0;
          const actualDeduction = committedAttendance?.[studentId]?.deductionUnits ?? 0;
          return <fieldset className="lesson-completion__row" key={studentId}>
            <legend>{student?.name ?? '未找到学生'}</legend>
            <div className="lesson-completion__choices">
              <label><input type="radio" name={`attendance-${studentId}`} value="attended" checked={choice.status === 'attended'} disabled={saveCommitted} onChange={() => setChoices((current) => ({ ...current, [studentId]: { status: 'attended', units: current[studentId]?.status === 'attended' ? current[studentId].units : '' } }))} />出勤</label>
              <label><input type="radio" name={`attendance-${studentId}`} value="absent" checked={choice.status === 'absent'} disabled={saveCommitted} onChange={() => setChoices((current) => ({ ...current, [studentId]: { status: 'absent', units: '0' } }))} />缺勤</label>
            </div>
            <label className="lesson-completion__units">本次扣课次数（明确填写）
              <input aria-label={`${student?.name ?? '学生'}本次扣课次数`} type="number" min="0" max="2147483647" step="1" inputMode="numeric" value={choice.status === 'absent' ? '0' : choice.units} disabled={choice.status !== 'attended' || saveCommitted} onChange={(event) => setChoices((current) => ({ ...current, [studentId]: { status: 'attended', units: event.target.value } }))} />
            </label>
            <p className="lesson-completion__balance">
              {saveCommitted && readbackStatus === 'pending'
                ? `完课已提交，正在回读余额；本次已扣 ${actualDeduction} 次。`
                : saveCommitted && readbackStatus === 'failed'
                  ? `完课已提交；本次已扣 ${actualDeduction} 次，当前余额待回读。`
                  : saveCommitted && balance
                    ? `当前余额 ${balance.remaining} 次；本次已扣 ${actualDeduction} 次。`
                    : saveCommitted
                      ? `完课已提交；本次已扣 ${actualDeduction} 次，当前余额待回读。`
                      : loading ? '正在读取当前余额…' : balance ? choice.status === 'absent'
                ? `当前余额 ${balance.remaining} 次；缺勤，本次不扣，确认后仍为 ${balance.remaining} 次。`
                : choice.status === 'attended' && choice.units !== '' && /^\d+$/.test(choice.units)
                  ? `当前余额 ${balance.remaining} 次 → 拟扣 ${units} 次 → 确认后 ${balance.remaining - units} 次。`
                  : `当前余额 ${balance.remaining} 次；选择出勤并填写扣课次数后显示变化。`
                : '当前余额不可用，暂不能确认。'}
            </p>
            {!saveCommitted && choice.status === 'attended' && balance && units > balance.remaining && <p role="alert" className="lesson-completion__error">余额不足，不能确认这项扣课。</p>}
          </fieldset>;
        })}
      </div>
      {readbackVerified && <p role="status" className="lesson-completion__success">完课已保存，当前余额已重新读取。核对上方余额后可关闭。</p>}
      <div className="dialog-actions">
        <button type="button" className="button secondary" onClick={onClose} disabled={saving}>{saveCommitted ? '关闭' : '取消'}</button>
        {!readbackVerified && <>
          {(loadError || saveCommitted) && <button type="button" className="button secondary" onClick={() => void readBalances(true, committedBalances ?? undefined)} disabled={refreshing}>{refreshing ? '正在重读…' : '重新读取余额'}</button>}
          {!saveCommitted && <button type="submit" className="button primary" disabled={!ready || incomplete || overBalance || saving}>{saving ? '正在保存…' : '确认完课并保存'}</button>}
        </>}
      </div>
      {ready && (incomplete || overBalance) && !saveCommitted && <p className="lesson-completion__hint" role="note">请完成所有出勤选择和明确扣课数量；缺勤默认不扣课，出勤也必须填写本次数量。</p>}
    </form>
  </Dialog>;
}
