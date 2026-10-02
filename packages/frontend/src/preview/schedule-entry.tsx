import type { DemoData, Schedule } from './data';
import { dateAdd } from './recurrence';

export type CompletionChoice = { status: 'attended' | 'absent'; units: string };
export type CompletionAttendance = { studentId: string; status: 'attended' | 'absent'; deductionUnits: number; expectedBalance: number };
export const defaultCompletionChoice = (): CompletionChoice => ({ status: 'attended', units: '1' });

export function isHistoricalSchedule(data: DemoData, schedule: Schedule, today: string) {
  return data.refreshedAt
    ? new Date(`${schedule.day}T${schedule.end}:00+08:00`).getTime() <= new Date(data.refreshedAt).getTime()
    : schedule.day < today;
}

/** Use the server snapshot, never the device wall clock, to protect elapsed same-day lessons. */
export function membershipStartDate(day: string, starts: string[], refreshedAt?: string, concrete?: Schedule): string {
  if (!refreshedAt) return day;
  const instants = concrete ? [new Date(`${concrete.day}T${concrete.start}:00+08:00`)] : starts.map((start) => new Date(`${day}T${start}:00+08:00`));
  return instants.some((start) => start <= new Date(refreshedAt)) ? dateAdd(day, 1) : day;
}

export function completionAttendance(data: DemoData, schedule: Schedule, choices: Record<string, CompletionChoice>): CompletionAttendance[] | null {
  const result: CompletionAttendance[] = [];
  for (const studentId of schedule.participants) {
    const student = data.students.find((item) => item.id === studentId);
    const choice = choices[studentId] ?? defaultCompletionChoice();
    const units = choice.status === 'absent' ? 0 : Number(choice.units);
    if (!student || (choice.status === 'attended' && !/^\d+$/.test(choice.units)) || !Number.isSafeInteger(units) || units < 0 || units > 2_147_483_647 || units > student.balance) return null;
    result.push({ studentId, status: choice.status, deductionUnits: units, expectedBalance: student.balance });
  }
  return result.length ? result : null;
}

export function HistoricalAttendance({ data, schedule, choices, onChange }: {
  data: DemoData; schedule: Schedule; choices: Record<string, CompletionChoice>; onChange: (studentId: string, choice: CompletionChoice) => void;
}) {
  return <fieldset className="historical-attendance"><legend>补录出勤与扣课</legend>
    <p>默认按每位学生出勤、扣 1 次补录；可修改，课时数量不按课程时长换算。保存后同时完课并更新余额。</p>
    {schedule.participants.map((id) => {
      const student = data.students.find((item) => item.id === id); const choice = choices[id] ?? defaultCompletionChoice();
      const units = choice.status === 'absent' ? 0 : Number(choice.units);
      const valid = choice.status === 'absent' || /^\d+$/.test(choice.units) && Number.isSafeInteger(units) && units <= 2_147_483_647;
      return <div key={id}>
        <strong>{student?.name ?? '学生资料待刷新'}</strong>
        <label>出勤<select aria-label={`${student?.name}出勤`} value={choice.status} onChange={(event) => onChange(id, { ...choice, status: event.target.value as CompletionChoice['status'] })}><option value="attended">已出勤</option><option value="absent">缺勤（不扣课）</option></select></label>
        <label>本次扣课次数<input aria-label={`${student?.name}本次扣课次数`} type="number" min="0" max="2147483647" step="1" value={choice.status === 'absent' ? '0' : choice.units} disabled={choice.status === 'absent'} onChange={(event) => onChange(id, { ...choice, units: event.target.value })} /></label>
        <p>{student && valid ? `调整前 ${student.balance} 次 → 本次 -${units} 次 → 保存后 ${student.balance - units} 次` : '请填写有效的扣课次数'}</p>
        {student && valid && units > student.balance && <p role="alert">余额不足，请修改扣课次数。</p>}
      </div>;
    })}
  </fieldset>;
}
