import type { PrismaClient } from '@prisma/client';
import { err, ok, validationError } from '@teacher-platform/contracts';
import { createLessonLedgerService } from '../../features/payments/index.js';
import type { FieldCipher } from '../../shared/field-encryption/index.js';
import type { ToolRegistry } from '../../shared/tool-registry/types.js';

export function registerDebtTool(registry: ToolRegistry, getClient: () => Promise<PrismaClient>, cipher: FieldCipher): void {
  registry.register({ name: 'payments.recordDebt', sideEffect: 'create', confirmation: 'none',
    description: '为当前老师的学生记录明确的欠费金额，不表示已缴费，也不改变课时余额。先查学生并确认身份；未指定日期时使用当天。',
    parameters: { type: 'object', additionalProperties: false, properties: {
      studentId: { type: 'string', description: '已核实的学生 ID' },
      amountCents: { type: 'integer', description: '欠费金额，单位分，必须大于零' },
      date: { type: 'string', description: '欠费日期，格式 YYYY-MM-DD；未指定则使用当天' },
      note: { type: 'string', description: '说明，可省略' },
    }, required: ['studentId', 'amountCents'] },
  }, async (args, context) => {
    if (!args || typeof args !== 'object' || Array.isArray(args)) return err(validationError('参数无效', 'arguments'));
    const a = args as Record<string, unknown>;
    if (Object.keys(a).some(k => !['studentId', 'amountCents', 'date', 'note'].includes(k))) return err(validationError('参数无效', 'arguments'));
    if (typeof a.studentId !== 'string' || !a.studentId.trim()) return err(validationError('需要明确学生', 'studentId'));
    if (typeof a.amountCents !== 'number' || !Number.isInteger(a.amountCents) || a.amountCents <= 0 || a.amountCents > 2147483647) return err(validationError('欠费金额必须是有效的正整数分', 'amountCents'));
    if (a.note !== undefined && typeof a.note !== 'string') return err(validationError('说明无效', 'note'));
    let occurredAt: Date | undefined;
    if (a.date !== undefined) {
      if (typeof a.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(a.date)) return err(validationError('日期格式应为 YYYY-MM-DD', 'date'));
      occurredAt = new Date(`${a.date}T00:00:00.000+08:00`);
      if (!Number.isFinite(occurredAt.getTime()) || new Date(occurredAt.getTime() + 28_800_000).toISOString().slice(0, 10) !== a.date) return err(validationError('日期无效', 'date'));
    }
    const result = await createLessonLedgerService({ getClient, cipher }).recordDebt({ teacherId: context.teacherId,
      studentId: a.studentId, amountCents: a.amountCents, occurredAt, note: a.note as string | undefined });
    return result.ok ? ok({ entry: result.value, saved: true }) : result;
  });
}
