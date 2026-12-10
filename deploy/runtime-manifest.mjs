// Deployment inputs only; the application continues to own its runtime behavior.
export const bridgeFiles = [
  'scripts/dsh-teaching-host.ts',
  'scripts/dsh-host-budget.ts',
  'scripts/dsh-backfill-outcomes.ts',
  'scripts/dsh-teaching-compaction.ts',
  'scripts/dsh-teaching-host-protocol.ts',
  'scripts/dsh-teaching-system-prompt.ts',
  'scripts/dsh-intent-confirmation-prompt.ts',
  'scripts/dsh-teaching-content-prompt.ts',
  'packages/backend/src/app/teaching-runtime/dsh-adapter-contract.ts',
  'packages/backend/src/app/teaching-runtime/runtime-driver.ts',
  'packages/backend/src/app/teaching-runtime/teaching-batch-limits.ts',
  'packages/backend/src/app/teaching-runtime/teaching-capabilities.ts',
  'packages/backend/src/app/teaching-runtime/operation-result-identity.ts',
];

export const dshEntrypoints = [
  'vendor/cordis',
  'packages/llm/llm',
  'packages/core/session',
  'packages/session/session-persistence-jsonl',
  'packages/session/session-projection',
  'packages/core/system-prompt',
  'packages/core/tools',
  'packages/core/agent',
  'packages/core/agent-loop',
  'packages/llm/token-meter',
  'packages/compaction/compaction-basic',
  'packages/llm/llm-deepseek',
];

export const forbiddenRuntimePackages = [
  'vite', 'vitest', 'eslint', 'typescript', 'react-refresh',
  '@vitejs/plugin-react', '@tailwindcss/vite',
  '@deepseek-ai/cordis-plugin-hmr',
];
