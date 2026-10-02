/** The single audited capability catalogue shared with the isolated DSH host.
 * Keep this module dependency-free: importing it must not load database clients,
 * credentials, business executors, or another agent runtime into the host.
 * `proposal` creates only a pending confirmation, never the business mutation. */
export type TeachingCapabilityDomain = 'students' | 'scheduling' | 'records' | 'payments' | 'feedback' | 'memos';
type Capability = Readonly<{ name: string; kind: 'query' | 'proposal'; domain: TeachingCapabilityDomain }>;

export const TEACHING_CAPABILITIES: readonly Capability[] = Object.freeze([
  { name: 'students.get', kind: 'query', domain: 'students' },
  { name: 'students.list', kind: 'query', domain: 'students' },
  { name: 'students.balance', kind: 'query', domain: 'payments' },
  { name: 'scheduling.list', kind: 'query', domain: 'scheduling' },
  { name: 'lessons.list', kind: 'query', domain: 'records' },
  { name: 'payments.list', kind: 'query', domain: 'payments' },
  { name: 'feedback.list', kind: 'query', domain: 'feedback' },
  { name: 'memos.list', kind: 'query', domain: 'memos' },
  { name: 'students.records.list', kind: 'query', domain: 'records' },
  { name: 'students.ledger', kind: 'query', domain: 'payments' },
  { name: 'feedback.context', kind: 'query', domain: 'feedback' },
  { name: 'students.create.prepare', kind: 'proposal', domain: 'students' },
  { name: 'scheduling.prepare', kind: 'proposal', domain: 'scheduling' },
  { name: 'memos.prepare', kind: 'proposal', domain: 'memos' },
  { name: 'lessons.backfillComplete.prepare', kind: 'proposal', domain: 'scheduling' },
  { name: 'lessons.backfillMemberZero.prepare', kind: 'proposal', domain: 'scheduling' },
  { name: 'students.updateProfile.prepare', kind: 'proposal', domain: 'students' },
  { name: 'students.updateStatus.prepare', kind: 'proposal', domain: 'students' },
  { name: 'scheduling.reschedule.prepare', kind: 'proposal', domain: 'scheduling' },
  { name: 'scheduling.cancel.prepare', kind: 'proposal', domain: 'scheduling' },
  { name: 'lessons.updateRecord.prepare', kind: 'proposal', domain: 'records' },
  { name: 'payments.create.prepare', kind: 'proposal', domain: 'payments' },
  { name: 'payments.update.prepare', kind: 'proposal', domain: 'payments' },
  { name: 'students.records.capture.prepare', kind: 'proposal', domain: 'records' },
  { name: 'memos.update.prepare', kind: 'proposal', domain: 'memos' },
  { name: 'memos.updateStatus.prepare', kind: 'proposal', domain: 'memos' },
  { name: 'feedback.updateContent.prepare', kind: 'proposal', domain: 'feedback' },
  { name: 'feedback.updateStatus.prepare', kind: 'proposal', domain: 'feedback' },
  { name: 'feedback.draft.create.prepare', kind: 'proposal', domain: 'feedback' },
].map(capability => Object.freeze(capability as Capability)));

const byName = new Map(TEACHING_CAPABILITIES.map(capability => [capability.name, capability]));
export const isTeachingProposal = (name: string): boolean => byName.get(name)?.kind === 'proposal';

export function teachingProposalNames(domains?: readonly TeachingCapabilityDomain[]): string[] {
  return TEACHING_CAPABILITIES.filter(capability => capability.kind === 'proposal'
    && (!domains || domains.includes(capability.domain))).map(capability => capability.name);
}

export function isAdmittedTeachingCapability(definition: { name: string; sideEffect: string; confirmation?: string }): boolean {
  const capability = byName.get(definition.name);
  return Boolean(capability
    && definition.sideEffect === (capability.kind === 'query' ? 'read' : 'create')
    && (definition.confirmation === undefined || definition.confirmation === 'none'));
}
