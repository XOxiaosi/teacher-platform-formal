import { describe, expect, it } from 'vitest';
import { validateSourceWriteScope } from '../../../src/app/teaching-runtime/source-write-scope.js';
import { paymentIntentDefaults } from '../../../src/app/teaching-runtime/payment-intent-defaults.js';
import type { Prisma } from '@prisma/client';

const now = new Date('2026-12-10T12:00:00Z');
describe('当前操作的口语与日期证明', () => {
  it.each([
    ['小林今天这堂课结束了，帮我记成已完成，扣1次', 'lessons.complete', {}],
    ['小林今天转来1200元，买6次课，帮我记一笔', 'payments.create.prepare', { amount: 1200, lessonCount: 6 }],
    ['小林明天那堂课停一下', 'scheduling.cancel.prepare', {}],
    ['修改小林每节单价为200元，其他资料不要改', 'students.updateProfile.prepare', { changes: { unitPriceCents: 20000 } }],
  ])('接受明确口语：%s', (message, tool, args) => {
    expect(validateSourceWriteScope(message, tool, args, now)).toMatchObject({ ok: true });
  });
  it.each(['昨天', '12月9日', '2026年12月9日', '2026-12-09'])('显式和省略日期一致：%s', async day => {
    const source = `登记小林${day}缴费1200元，6次课`;
    for (const explicit of [true, false]) {
      const args: Record<string, unknown> = { studentId: 'synthetic', amount: 1200, lessonCount: 6,
        ...(explicit ? { paidAt: '2026-12-09T00:00:00+08:00' } : {}) };
      const proof = await paymentIntentDefaults({} as Prisma.TransactionClient, 'synthetic', source, args, now);
      expect(proof, JSON.stringify(proof)).toMatchObject({ ok: true });
      if (proof.ok) expect(validateSourceWriteScope(source, 'payments.create.prepare', proof.value, now)).toMatchObject({ ok: true });
      expect(new Date(String(args.paidAt)).toISOString()).toBe('2026-12-08T16:00:00.000Z');
    }
  });
  it.each([
    ['不要取消小林明天的课程', 'scheduling.cancel.prepare', {}],
    ['如果小林缴费1200元，买6次课', 'payments.create.prepare', { amount: 1200, lessonCount: 6 }],
    ['登记小林昨天缴费1200元，6次课', 'payments.create.prepare', { amount: 1201, lessonCount: 6 }],
    ['登记小林昨天缴费1200元，6次课', 'payments.create.prepare', { paidAt: '2026-12-10T00:00:00+08:00' }],
    ['登记小林2026年2月30日缴费1200元', 'payments.create.prepare', { paidAt: 'invalid' }],
  ])('保留否定、条件及数值校验：%s', (message, tool, args) => {
    expect(validateSourceWriteScope(message, tool, args, now)).toMatchObject({ ok: false });
  });
});
