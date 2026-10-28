import type { Prisma } from '@prisma/client';
import { err, notFound, ok, validationError } from '@teacher-platform/contracts';
import { createSchedulingCommandService, SchedulingCommandRollback } from '../../features/scheduling-commands/index.js';
import { parseRfc3339Instant } from '../../features/feedback/rfc3339-instant.js';
import { createChangelogService } from '../../shared/changelog/index.js';
import { createFieldCipherFromEnv, decryptFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import type { ConfirmableActionExecutor } from './types.js';
import { executeCompletedScheduleVoid, parseCompletedScheduleVoid } from './completed-schedule-void.js';

const invalid = (message: string) => err(validationError(message, 'parameters'));
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const local = (date: Date) => new Date(date.getTime() + 8 * 60 * 60 * 1000).toISOString();
const fractionalTime = (value: unknown) => typeof value === 'string' && /[1-9]/u.test(value.match(/\.(\d+)(?:Z|[+-]\d{2}:\d{2})$/u)?.[1] ?? '');

/** Formal courses use the same commands as the timetable; legacy rows retain their old contract. */
export function createSchedulingCommandExecutor(
  tx: Prisma.TransactionClient,
  kind: 'reschedule' | 'cancel',
  legacy: ConfirmableActionExecutor,
  suppliedCipher?: FieldCipher,
): ConfirmableActionExecutor {
  return { async execute(input) {
    const args = input.parameters;
    if (input.target.type !== 'Schedule' || !record(args) || args.scheduleId !== input.target.id) {
      return invalid('待确认操作 target 与 parameters 不一致');
    }
    const row = await tx.schedule.findFirst({ where: { id: input.target.id, teacherId: input.teacherId },
      include: { participants: { orderBy: { createdAtTs: 'asc' } } } });
    if (!row) return err(notFound('日程不存在'));
    if (kind === 'cancel' && Object.hasOwn(args, 'completedVoid')) {
      if (Object.keys(args).sort().join(',') !== 'completedVoid,scheduleId') return invalid('已完成课程确认内容无效');
      const expected = parseCompletedScheduleVoid(args.completedVoid, row.id);
      if (!expected) return invalid('已完成课程确认快照无效，请重新核对');
      const result = await executeCompletedScheduleVoid(tx, input.teacherId, expected, suppliedCipher ?? createFieldCipherFromEnv());
      if (!result.ok) return result;
      return ok({ summary: `已删除课程并退回课时：${expected.rows.map(item => `${item.studentName} ${item.refund} 课时`).join('；')}`, references: [{ type: 'Schedule' as const, id: row.id }] });
    }
    if (row.classFormat === null) return legacy.execute(input);
    if (row.classFormat !== 'one_to_one' && row.classFormat !== 'small_group') return invalid('课程形式无效，请核对课表');
    const keys = kind === 'cancel' ? ['scheduleId', 'expectedUpdatedAt'] : ['scheduleId', 'expectedUpdatedAt', 'replacement'];
    if (Object.keys(args).length !== keys.length || Object.keys(args).some(key => !keys.includes(key))
      || typeof args.expectedUpdatedAt !== 'string' || !parseRfc3339Instant(args.expectedUpdatedAt)) {
      return invalid('确认快照缺少有效版本，请重新准备确认卡');
    }
    const cipher = suppliedCipher ?? createFieldCipherFromEnv();
    const scheduling = createSchedulingCommandService({ getClient: async () => tx, cipher,
      completionFactory: () => ({ completeSchedule: async () => invalid('改期或取消不执行完课或扣课') }) });
    const version = { clientRequestId: `agent-confirmed:${input.pendingActionId}`, expectedUpdatedAt: args.expectedUpdatedAt };
    try {
      let result;
      if (kind === 'cancel') {
        result = await scheduling.cancel(input.teacherId, row.id, version);
      } else {
        const replacement = args.replacement;
        if (!record(replacement) || Object.keys(replacement).length !== 2
          || Object.keys(replacement).some(key => !['scheduledStart', 'scheduledEnd'].includes(key))) return invalid('改期时间格式无效');
        const start = parseRfc3339Instant(replacement.scheduledStart);
        const end = parseRfc3339Instant(replacement.scheduledEnd);
        // Timetable commands operate on whole minutes within one local day. Never silently truncate a confirmed time.
        if (!start || !end || end <= start || fractionalTime(replacement.scheduledStart) || fractionalTime(replacement.scheduledEnd)
          || start.getTime() % 60000 !== 0 || end.getTime() % 60000 !== 0
          || local(start).slice(0, 10) !== local(end).slice(0, 10)) return invalid('改期需提供同一天内、精确到分钟的有效起止时间');
        result = await scheduling.saveOccurrence(input.teacherId, row.id, {
          ...version, day: local(start).slice(0, 10), start: local(start).slice(11, 16), end: local(end).slice(11, 16),
          participants: row.participants.map(participant => participant.studentId),
          format: row.classFormat === 'small_group' ? '小班' : '一对一',
          location: row.locationCiphertext ? decryptFieldValue(cipher, row.locationCiphertext) : '',
          note: row.operationalNoteCiphertext ? decryptFieldValue(cipher, row.operationalNoteCiphertext) : '',
        });
      }
      if (!result.ok) return result;
      const saved = result.value.schedules.find(schedule => schedule.id === row.id);
      if (!saved) return invalid('排课保存回读缺失');
      const audit = await createChangelogService(tx, cipher).recordChange({ teacherId: input.teacherId,
        module: 'scheduling', action: kind === 'cancel' ? 'cancel' : 'update', targetType: 'Schedule', targetId: row.id,
        before: { scheduledStart: row.scheduledStartTs.toISOString(), scheduledEnd: row.scheduledEndTs.toISOString(), status: row.status },
        after: { day: saved.day, start: saved.start, end: saved.end, status: saved.status }, source: input.executionSource ?? 'agent-confirmed' });
      if (!audit.ok) return audit;
      return ok({ summary: kind === 'cancel' ? '日程已取消' : '日程已改期', references: [{ type: 'Schedule' as const, id: row.id }] });
    } catch (caught) {
      // The confirmation owner will roll back both the pending-action claim and command writes.
      if (caught instanceof SchedulingCommandRollback) return caught.result;
      throw caught;
    }
  } };
}
