import type { PrismaClient } from '@prisma/client';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import type { AiBudgetService } from '../../features/provider-usage/ai-budget-service.js';
import type { ProviderUsageService } from '../../features/provider-usage/index.js';
import type { TrustedClock } from '../../shared/trusted-clock/index.js';
import { createAiOperations } from '../teaching-runtime/ai-operations.js';
import { createOctopTeachingRuntime } from '../teaching-runtime/octop-runtime.js';
import { createConfiguredRealDshDriver } from './real-dsh-config.js';

export function createConfiguredTeachingRuntime(
  localSafeMode: boolean, providerUsage: () => ProviderUsageService | undefined,
  budget: AiBudgetService, prisma: PrismaClient, clock: TrustedClock,
) {
  const path = process.env.TEACHER_OCTOP_LOCAL_CONFIG;
  if (!path) return createConfiguredRealDshDriver(providerUsage, process.env, budget, prisma);
  if (!localSafeMode || process.env.LISTEN_HOST !== '127.0.0.1') throw new Error('Octop 仅支持回环地址的本地验收环境');

  const root = resolve(__dirname, '../../../../..');
  const externalPath = (value: unknown, directory = false): string => {
    if (typeof value !== 'string' || !isAbsolute(value)) throw new Error('Octop 私有路径无效');
    const physical = realpathSync(value);
    const relationship = relative(root, physical);
    if ((!isAbsolute(relationship) && !/^\.\.(?:[\\/]|$)/.test(relationship))
      || !(directory ? statSync(physical).isDirectory() : statSync(physical).isFile())) {
      throw new Error('Octop 私有路径必须在源码目录之外');
    }
    return physical;
  };
  const config = JSON.parse(readFileSync(externalPath(path), 'utf8')) as Record<string, unknown>;
  const model = 'deepseek-flash';
  return createOctopTeachingRuntime({
    python: externalPath(config.python), keyFile: externalPath(config.keyFile),
    workspace: externalPath(config.workspace, true), host: resolve(root, 'scripts/octop-teaching-host.py'),
    model, budget, clock, onModelCall: createAiOperations(prisma).logCall,
    async onUsage(record) {
      const service = providerUsage();
      if (!service) throw new Error('Octop 用量服务不可用');
      await service.record({ teacherId: record.teacherId, providerName: 'deepseek', model,
        promptTokens: record.cost.inputTokens ?? 0, completionTokens: record.cost.outputTokens ?? 0,
        taskId: record.taskId, executionId: record.executionId, sessionId: record.sessionId,
        eventKey: record.eventKey, outcome: record.outcome, usageStatus: record.cost.usageStatus ?? 'unknown',
        synthetic: false });
    },
  });
}
