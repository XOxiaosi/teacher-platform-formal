import { Prisma } from '@prisma/client';
import { err, ok, validationError, versionConflict, type Result, type CommonError } from '@teacher-platform/contracts';
import { createSchedulingCommandService, type ScheduleFields } from '../../features/scheduling-commands/index.js';
import { createMemoService } from '../../features/memos/index.js';
import { createChangelogService } from '../../shared/changelog/index.js';
import { decryptFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import type { ConfirmableActionExecutor, ConfirmationObjectReference } from './types.js';

export type CreateAction = 'students.create' | 'scheduling.create' | 'memos.create';
export const STUDENT_CREATE_REPLY_HINT = '尚未保存，请补充学生姓名；年级可稍后补充。';
export type Candidate = (ScheduleFields & { kind: 'schedule' } & ({ recurrence: 'once' } | { recurrence: 'weekly'; weekdays: number[]; endDate?: string }))
  | { kind: 'memo'; title: string; content: string; dueAt?: string }
  | { kind: 'student'; name: string; grade: string; source?: string; stageGoal?: string; namesakeDecision?: 'new' };
const invalid = (message: string) => err(validationError(message, 'parameters'));
const text = (v: unknown, max = 2000): v is string => typeof v === 'string' && !!v.trim() && v.length <= max;
const validDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(v)
  && Number.isFinite(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay() || 7;

/** Resolve a proposal, never a business write, against the database clock. */
function nextWeeklyDay(days: number[], start: string, now?: Date): string | undefined {
  if (!now || !Number.isFinite(now.getTime())) return undefined;
  const date = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  for (let offset = 0; offset <= 7; offset++) {
    const day = date.toISOString().slice(0, 10);
    if (days.includes(weekday(day)) && Date.parse(`${day}T${start}:00+08:00`) >= now.getTime()) return day;
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return undefined;
}

export function parseCreateCandidate(action: CreateAction, raw: unknown, now?: Date): Result<Candidate, CommonError> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid('请补全待确认内容');
  const a = raw as Record<string, unknown>;
  if (action === 'students.create') {
    if (Object.keys(a).some(key => !['name', 'grade', 'source', 'stageGoal', 'namesakeDecision'].includes(key))) return invalid('学生资料包含不支持的字段');
    if (!text(a.name, 80)) return err(validationError('请补充学生姓名（1 至 80 字）', 'name'));
    if (a.grade !== undefined && (typeof a.grade !== 'string' || a.grade.length > 40)) return err(validationError('年级须为不超过 40 字的文字', 'grade'));
    if (a.namesakeDecision !== undefined && a.namesakeDecision !== 'new') return invalid('同名选择无效');
    if (a.source !== undefined && (typeof a.source !== 'string' || a.source.length > 200)) return err(validationError('学生来源须为不超过 200 字的文字', 'source'));
    if (a.stageGoal !== undefined && (typeof a.stageGoal !== 'string' || a.stageGoal.length > 2000)) return err(validationError('阶段目标须为不超过 2000 字的文字', 'stageGoal'));
    return ok({ kind: 'student', name: a.name.trim(), grade: typeof a.grade === 'string' ? a.grade.trim() : '',
      ...(a.namesakeDecision === 'new' ? { namesakeDecision: 'new' as const } : {}),
      ...(typeof a.source === 'string' && a.source.trim() ? { source: a.source.trim() } : {}),
      ...(typeof a.stageGoal === 'string' && a.stageGoal.trim() ? { stageGoal: a.stageGoal.trim() } : {}) });
  }
  if (action === 'memos.create') {
    if (Object.keys(a).some(key => !['title', 'content', 'dueAt'].includes(key))) return invalid('备忘包含不支持的字段');
    if (!text(a.title, 120) || !text(a.content)) return invalid('请补充备忘标题和内容');
    if (a.dueAt !== undefined) {
      const match = typeof a.dueAt === 'string' ? a.dueAt.match(/^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d{1,3})?)?(Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/u) : null;
      if (!match || !Number.isFinite(Date.parse(a.dueAt as string))
        || new Date(`${match[1]}T00:00:00Z`).toISOString().slice(0, 10) !== match[1]) return invalid('请确认备忘的具体日期和带时区时间');
    }
    return ok({ kind: 'memo', title: a.title.trim(), content: a.content.trim(), ...(a.dueAt ? { dueAt: a.dueAt as string } : {}) });
  }
  if (Object.keys(a).some(key => !['day', 'start', 'end', 'location', 'participants', 'format', 'note', 'recurrence', 'weekdays', 'endDate'].includes(key))) return invalid('排期包含不支持的字段');
  if (a.recurrence !== 'once' && a.recurrence !== 'weekly') return invalid('排期支持仅一次或每周重复');
  const time = (v: unknown): v is string => typeof v === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(v);
  if (!time(a.start) || !time(a.end) || a.end <= a.start) return invalid('请补充同一天内有效的开始和结束时间');
  if (a.day !== undefined && !validDay(a.day)) return invalid('请将周几核对为明确的北京时间日期');
  let days: number[] = [];
  if (a.recurrence === 'weekly') {
    const supplied = a.weekdays ?? (validDay(a.day) ? [weekday(a.day)] : []);
    if (!Array.isArray(supplied) || !supplied.length || !supplied.every(day => Number.isInteger(day) && day >= 1 && day <= 7)) return invalid('请明确每周上课的星期（周一为1，周日为7）');
    days = [...new Set<number>(supplied)].sort((a, b) => a - b);
  } else if (a.weekdays !== undefined || a.endDate !== undefined) return invalid('仅一次课程不能带重复规则');
  const day = a.day ?? (a.recurrence === 'weekly' ? nextWeeklyDay(days, a.start, now) : undefined);
  if (!validDay(day)) return invalid('请提供具体日期，或每周星期以准备最近一次上课的确认卡');
  if (a.endDate !== undefined && (!validDay(a.endDate) || a.endDate < day)) return invalid('重复结束日期不得早于开始日期');
  if (a.location !== undefined && (typeof a.location !== 'string' || a.location.length > 200)) return invalid('地点格式无效或过长');
  if (!Array.isArray(a.participants) || !a.participants.every(id => text(id, 128))
      || !a.participants.length) return invalid('请明确参与学生名单');
  const participants = [...new Set<string>(a.participants)].sort();
  const format = a.format ?? (participants.length === 1 ? '一对一' : '小班');
  if (format !== '一对一' && format !== '小班') return invalid('课程形式必须为一对一或小班');
  if (format === '一对一' && participants.length !== 1) return invalid('参与名单与课程形式不一致');
  if (a.note !== undefined && (typeof a.note !== 'string' || a.note.length > 1000)) return invalid('备注过长或格式无效');
  const base: ScheduleFields & { kind: 'schedule' } = { kind: 'schedule', day, start: a.start, end: a.end, location: typeof a.location === 'string' && a.location.trim() ? a.location.trim() : '待补充',
    participants, format, note: typeof a.note === 'string' ? a.note.trim() : '' };
  return a.recurrence === 'weekly'
    ? ok({ ...base, recurrence: 'weekly', weekdays: days, ...(typeof a.endDate === 'string' ? { endDate: a.endDate } : {}) })
    : ok({ ...base, recurrence: 'once' });
}

export function createTeachingCreateExecutors(tx: Prisma.TransactionClient, cipher?: FieldCipher): Record<CreateAction, ConfirmableActionExecutor> {
  function executor(action: CreateAction): ConfirmableActionExecutor {
    return { async execute(input) {
      const targetType = action === 'scheduling.create' ? 'Schedule' : action === 'memos.create' ? 'Memo' : 'Student';
      if (input.target.type !== targetType || !input.target.id.startsWith('proposal:')) return invalid('创建操作引用不匹配');
      const wrapper = input.parameters as { candidate?: unknown; studentVersions?: Record<string, string> } | null;
      if (!wrapper || Object.keys(wrapper).some(key => !['candidate', 'studentVersions'].includes(key))) return invalid('确认快照无效');
      const parsed = parseCreateCandidate(action, wrapper.candidate); if (!parsed.ok) return parsed;
      const value = parsed.value;
      let id: string;
      let referenceType: ConfirmationObjectReference['type'] = input.target.type;
      if (value.kind === 'schedule') {
        const students = await tx.student.findMany({ where: { teacherId: input.teacherId, id: { in: value.participants } } });
        if (students.length !== value.participants.length || students.some(student => wrapper.studentVersions?.[student.id] !== student.updatedAtTs.toISOString())) return err(versionConflict());
        const scheduling = createSchedulingCommandService({ getClient: async () => tx, cipher,
          completionFactory: () => ({ completeSchedule: async () => invalid('创建排期不执行完课或扣课') }) });
        const saved = value.recurrence === 'weekly'
          ? await scheduling.createRule(input.teacherId, { startDate: value.day, weekdays: value.weekdays, endDate: value.endDate,
            start: value.start, end: value.end, participants: value.participants, format: value.format, location: value.location, note: value.note, clientRequestId: input.target.id })
          : await scheduling.saveOnce(input.teacherId, { ...value, clientRequestId: input.target.id });
        if (!saved.ok) return saved;
        const row = value.recurrence === 'weekly'
          ? await tx.recurrenceRule.findFirst({ where: { teacherId: input.teacherId, clientRequestId: input.target.id } })
          : await tx.schedule.findFirst({ where: { teacherId: input.teacherId, clientRequestId: input.target.id } });
        if (!row) return invalid('排期保存回执缺失');
        id = row.id;
        if (value.recurrence === 'weekly') referenceType = 'RecurrenceRule';
      } else if (value.kind === 'memo') {
        const saved = await createMemoService({ prisma: tx, cipher }).createMemo({ teacherId: input.teacherId,
          title: value.title, content: value.content, dueAt: value.dueAt ? new Date(value.dueAt) : undefined, source: input.executionSource ?? 'agent-confirmed' });
        if (!saved.ok) return saved;
        id = saved.value.id;
      } else {
        const duplicate = await tx.student.findFirst({ where: { teacherId: input.teacherId, name: value.name }, select: { id: true } });
        if (duplicate && value.namesakeDecision !== 'new') return invalid('已有同名学生：是同一个人、新学生，还是取消？');
        if (duplicate && value.namesakeDecision === 'new') {
          const existingNames = new Set((await tx.student.findMany({where:{teacherId:input.teacherId},select:{name:true}})).map(s=>decryptFieldValue(cipher,s.name)));
          let suffix=2;
          while(existingNames.has(`${value.name}（${suffix}）`)) suffix++;
          value.name = `${value.name}（${suffix}）`;
        }
        const saved = await tx.student.create({ data: { teacherId: input.teacherId, name: value.name, grade: value.grade,
          source: value.source ?? 'agent', ...(value.stageGoal ? { stageGoal: value.stageGoal } : {}) }, select: { id: true } });
        id = saved.id;
      }
      const audit = await createChangelogService(tx, cipher).recordChange({ teacherId: input.teacherId,
        module: value.kind === 'schedule' ? 'scheduling' : value.kind === 'memo' ? 'memos' : 'students', action: 'create', targetType: value.kind === 'student' ? 'Student' : referenceType,
        targetId: id, before: null, after: { ...value }, source: input.executionSource ?? 'agent-confirmed' });
      if (!audit.ok) return audit;
      return ok({ summary: value.kind === 'schedule' ? value.recurrence === 'weekly' ? `每周重复课程已保存，首节 ${value.day} ${value.start}–${value.end}，未扣课时` : `课程已保存，${value.day} ${value.start}–${value.end}，未扣课时；如需每周重复，请告诉我`
        : value.kind === 'memo' ? '备忘已保存到待办' : `学生 ${value.name} 已保存`, references: [{ type: value.kind === 'student' ? 'Student' : referenceType, id }] });
    } };
  }
  return { 'students.create': executor('students.create'), 'scheduling.create': executor('scheduling.create'), 'memos.create': executor('memos.create') };
}
