/** The single audited capability catalogue shared with the isolated DSH host.
 * Keep this module dependency-free: importing it must not load database clients,
 * credentials, business executors, or another agent runtime into the host.
 * `proposal` creates only a pending confirmation. `direct` is reserved for
 * narrow, server-authorized exceptions whose request scope is checked again
 * by the registered handler. */
export type TeachingCapabilityDomain = 'students' | 'scheduling' | 'records' | 'payments' | 'feedback' | 'memos' | 'materials' | 'teacher';
type Capability = Readonly<{ name: string; kind: 'query' | 'proposal' | 'direct'; domain: TeachingCapabilityDomain;
  sideEffect?: string; confirmation?: string }>;

export const TEACHING_CAPABILITIES: readonly Capability[] = Object.freeze([
  { name: 'students.get', kind: 'query', domain: 'students' },
  { name: 'students.list', kind: 'query', domain: 'students' },
  { name: 'students.balance', kind: 'query', domain: 'payments' },
  { name: 'scheduling.list', kind: 'query', domain: 'scheduling' },
  { name: 'scheduling.rules.list', kind: 'query', domain: 'scheduling' },
  { name: 'lessons.list', kind: 'query', domain: 'records' },
  { name: 'payments.list', kind: 'query', domain: 'payments' },
  { name: 'feedback.list', kind: 'query', domain: 'feedback' },
  { name: 'memos.list', kind: 'query', domain: 'memos' },
  { name: 'students.records.list', kind: 'query', domain: 'records' },
  { name: 'communications.list', kind: 'query', domain: 'records' },
  { name: 'students.ledger', kind: 'query', domain: 'payments' },
  { name: 'feedback.context', kind: 'query', domain: 'feedback' },
  { name: 'materials.candidates.list', kind: 'query', domain: 'materials' },
  { name: 'materials.candidates.get', kind: 'query', domain: 'materials' },
  { name: 'teacher.preferences.get', kind: 'query', domain: 'teacher' },
  { name: 'teacher.usage.summary', kind: 'query', domain: 'teacher' },
  { name: 'teacher.usage.budget', kind: 'query', domain: 'teacher' },
  { name: 'teacher.service.status', kind: 'query', domain: 'teacher' },
  { name: 'teacher.help', kind: 'query', domain: 'teacher' },
  { name: 'students.create', kind: 'direct', domain: 'students', sideEffect: 'create' },
  { name: 'students.create.prepare', kind: 'proposal', domain: 'students' },
  { name: 'students.intake.prepare', kind: 'proposal', domain: 'students' },
  { name: 'scheduling.prepare', kind: 'proposal', domain: 'scheduling' },
  { name: 'memos.prepare', kind: 'proposal', domain: 'memos' },
  { name: 'lessons.backfillComplete.prepare', kind: 'proposal', domain: 'scheduling' },
  { name: 'lessons.backfillGroupComplete.prepare', kind: 'proposal', domain: 'scheduling' },
  { name: 'lessons.complete.prepare', kind: 'proposal', domain: 'scheduling' },
  { name: 'lessons.statusCorrection.prepare', kind: 'proposal', domain: 'scheduling' },
  { name: 'lessons.backfillMemberZero.prepare', kind: 'proposal', domain: 'scheduling' },
  { name: 'students.updateProfile.prepare', kind: 'proposal', domain: 'students' },
  { name: 'students.updateStatus.prepare', kind: 'proposal', domain: 'students' },
  { name: 'scheduling.reschedule.prepare', kind: 'proposal', domain: 'scheduling' },
  { name: 'scheduling.cancel.prepare', kind: 'proposal', domain: 'scheduling' },
  { name: 'lessons.updateRecord.prepare', kind: 'proposal', domain: 'records' },
  { name: 'payments.create.prepare', kind: 'proposal', domain: 'payments' },
  { name: 'payments.update.prepare', kind: 'proposal', domain: 'payments' },
  { name: 'students.records.capture.prepare', kind: 'proposal', domain: 'records' },
  { name: 'communications.create.prepare', kind: 'proposal', domain: 'records' },
  { name: 'memos.update.prepare', kind: 'proposal', domain: 'memos' },
  { name: 'memos.updateStatus.prepare', kind: 'proposal', domain: 'memos' },
  { name: 'feedback.updateContent.prepare', kind: 'proposal', domain: 'feedback' },
  { name: 'feedback.updateStatus.prepare', kind: 'proposal', domain: 'feedback' },
  { name: 'feedback.draft.create.prepare', kind: 'proposal', domain: 'feedback' },
  { name: 'scheduling.rule.setEnabled.prepare', kind: 'proposal', domain: 'scheduling' },
  { name: 'scheduling.rule.replaceFrom.prepare', kind: 'proposal', domain: 'scheduling' },
  { name: 'scheduling.rule.endFrom.prepare', kind: 'proposal', domain: 'scheduling' },
  { name: 'scheduling.restore.prepare', kind: 'proposal', domain: 'scheduling' },
  { name: 'teacher.preferences.update.prepare', kind: 'proposal', domain: 'teacher' },
  { name: 'materials.candidates.edit.prepare', kind: 'proposal', domain: 'materials', sideEffect: 'update', confirmation: 'required' },
  { name: 'materials.candidates.defer.prepare', kind: 'proposal', domain: 'materials', sideEffect: 'update', confirmation: 'required' },
  { name: 'materials.candidates.reject.prepare', kind: 'proposal', domain: 'materials', sideEffect: 'destructive', confirmation: 'required' },
  { name: 'materials.candidates.archive.prepare', kind: 'proposal', domain: 'materials', sideEffect: 'create', confirmation: 'required' },
].map(capability => Object.freeze(capability as Capability)));

const byName = new Map(TEACHING_CAPABILITIES.map(capability => [capability.name, capability]));
export const isTeachingProposal = (name: string): boolean => byName.get(name)?.kind === 'proposal';
export const isTeachingDirectCapability = (name: string): boolean => byName.get(name)?.kind === 'direct';

export function teachingProposalNames(domains?: readonly TeachingCapabilityDomain[]): string[] {
  return TEACHING_CAPABILITIES.filter(capability => capability.kind === 'proposal'
    && (!domains || domains.includes(capability.domain))).map(capability => capability.name);
}

export function isAdmittedTeachingCapability(definition: { name: string; sideEffect: string; confirmation?: string }): boolean {
  const capability = byName.get(definition.name);
  return Boolean(capability
    && definition.sideEffect === (capability.sideEffect ?? (capability.kind === 'query' ? 'read' : 'create'))
    && (definition.confirmation ?? 'none') === (capability.confirmation ?? 'none'));
}
