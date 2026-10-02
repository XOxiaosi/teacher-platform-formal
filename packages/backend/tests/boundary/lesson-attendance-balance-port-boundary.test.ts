import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const backendRoot = fileURLToPath(new URL('../..', import.meta.url));

describe('lesson attendance balance dependency boundary', () => {
  it('keeps payment-ledger mechanics in app composition behind the lessons port', () => {
    const lessonService = readFileSync(resolve(backendRoot, 'src/features/lessons/lesson-service.ts'), 'utf8');
    const port = readFileSync(resolve(backendRoot, 'src/features/lessons/types.ts'), 'utf8');
    const appComposition = readFileSync(resolve(backendRoot, 'src/app/composition/lesson-attendance-balance-port.ts'), 'utf8');

    expect(lessonService).not.toContain('features/payments');
    expect(port).toContain('LessonAttendanceBalancePort');
    expect(appComposition).toContain('advanceStudentLedgerRevision');
    expect(appComposition).toContain('createLessonLedgerService');
  });
});
