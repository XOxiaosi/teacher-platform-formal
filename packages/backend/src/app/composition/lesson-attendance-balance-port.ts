import { ok } from '@teacher-platform/contracts';
import { advanceStudentLedgerRevision, createLessonLedgerService } from '../../features/payments/index.js';
import type { LessonAttendanceBalancePort } from '../../features/lessons/types.js';

/** Keeps payment/ledger mechanics in the app composition layer. */
export function createLessonAttendanceBalancePort(): LessonAttendanceBalancePort {
  return {
    async advanceRevisionAndReadBalance({ tx, teacherId, studentId }) {
      const revision = await advanceStudentLedgerRevision(tx, teacherId, studentId);
      if (!revision.ok) return revision;
      const ledger = createLessonLedgerService({ getClient: async () => tx });
      const balance = await ledger.calculateBalance({ teacherId, studentId });
      if (!balance.ok) return balance;
      return ok({ remaining: balance.value.remaining });
    },
  };
}
