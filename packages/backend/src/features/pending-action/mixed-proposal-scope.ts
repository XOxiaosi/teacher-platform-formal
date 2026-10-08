import { AsyncLocalStorage } from 'node:async_hooks';

export interface MixedProposalScope {
  teacherId: string;
  conversationId: string;
  taskId: string;
  executionId: string;
  autoSaveOnly?: boolean;
  leaseToken?: string;
  leaseEpoch?: number;
}
const scope = new AsyncLocalStorage<Readonly<MixedProposalScope>>();
/** Server-only context; model arguments cannot opt into or out of grouping. */
export const runWithMixedProposalScope = <T>(value: MixedProposalScope, work: () => T): T => scope.run(Object.freeze({ ...value }), work);
export const currentMixedProposalScope = () => scope.getStore();
