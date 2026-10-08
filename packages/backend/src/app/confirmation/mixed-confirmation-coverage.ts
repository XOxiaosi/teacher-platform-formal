import type { PendingActionData } from '../../features/pending-action/types.js';
import { AUTO_SAVE_ACTIONS } from '../teaching-runtime/teaching-write-policy.js';

const HIGH_ACTIONS: Readonly<Record<string, string>> = {
  'students.create.prepare': 'students.create',
  'students.intake.prepare': 'students.intake',
  'scheduling.prepare': 'scheduling.create',
  'lessons.complete.prepare': 'scheduling.complete',
  'lessons.statusCorrection.prepare': 'lessons.correctStatus',
};
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** Checks prepared operation domains, not a model's claim that its work is complete. */
export function hasMixedProposalCoverage(actions: PendingActionData[], requestedWrites: readonly string[]): boolean {
  const actual = new Set<string>(actions.map(action => action.actionName));
  for (const action of actions) {
    if (action.actionName !== 'students.intake' || !object(action.parameters) || !object(action.parameters.request)) continue;
    const request = action.parameters.request;
    if (Array.isArray(request.students) && request.students.length) {
      actual.add('students.create');
      if (request.students.some(student => object(student) && object(student.payment))) actual.add('payments.create');
    }
    if (request.weeklySchedule || request.onceSchedule) actual.add('scheduling.create');
    if (Array.isArray(request.historySessions) && request.historySessions.length) actual.add('lessons.backfillComplete');
  }
  const low = requestedWrites.filter(tool => Object.hasOwn(AUTO_SAVE_ACTIONS, tool));
  const high = requestedWrites.filter(tool => !Object.hasOwn(AUTO_SAVE_ACTIONS, tool));
  if (!low.length || !high.length) return false;
  return low.every(tool => actual.has(AUTO_SAVE_ACTIONS[tool]!))
    && high.every(tool => {
      // Intake is an alternate compound preparation tool, rather than a second student creation.
      if (tool === 'students.intake.prepare' && high.length > 1) return true;
      return actual.has(HIGH_ACTIONS[tool] ?? tool.replace(/\.prepare$/u, ''));
    });
}
