import { assessTeachingRequest } from './teaching-request-policy.js';
import type { StudentIntakeAuthorization } from './student-intake-parser.js';

/** Rebuild a grant from the authenticated current user turn, never a model draft. */
export function intakeAuthorizationFromSource(source: string): StudentIntakeAuthorization | undefined {
  const policy = assessTeachingRequest(source);
  if (policy.intakeAuthorization) return policy.intakeAuthorization;
  if (!policy.studentCreateAuthorization) return undefined;
  return { students: [policy.studentCreateAuthorization], writes: ['students.create.prepare'] };
}
