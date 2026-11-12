import { err, ok, validationError } from '@teacher-platform/contracts';
import { moneyPresentation } from './money-presentation.js';
import type { CommonError, Result } from '@teacher-platform/contracts';
import type { ToolDefinition, ToolRegistry } from '../../shared/tool-registry/types.js';
import { isAdmittedTeachingCapability, isTeachingDirectCapability } from './teaching-capabilities.js';

// The teaching runtime exposes audited reads, explicit student creation, and
// guarded request writes. Ambiguous requests retain authenticated confirmation;
// clear requests execute through the same owned transaction. Plugins cannot expand it.

export interface TeachingQueryTools {
  definitions: readonly ToolDefinition[];
  execute(name: string, args: unknown): Promise<Result<unknown, CommonError>>;
}

export function createTeachingQueryTools(registry: ToolRegistry, teacherId: string,
  directGrants: readonly string[] = []): TeachingQueryTools {
  if (!teacherId.trim()) throw new Error('Teaching tools require an authenticated teacher');
  const allowed = isAdmittedTeachingCapability;
  const grantedDirectTools = new Set(directGrants.filter(isTeachingDirectCapability));
  const definitions = registry.list().filter(tool => allowed(tool)
    && (!isTeachingDirectCapability(tool.name) || grantedDirectTools.has(tool.name))).map((tool) => structuredClone(tool));
  const exposed = new Set(definitions.map((tool) => tool.name));
  return {
    definitions,
    async execute(name, args) {
      const current = registry.list().find((tool) => tool.name === name);
      if (!exposed.has(name) || !current || !allowed(current)
        || (isTeachingDirectCapability(name) && !grantedDirectTools.has(name))) {
        return err(validationError('当前教学助手不支持这项操作', 'tool'));
      }
      if (!args || typeof args !== 'object' || Array.isArray(args)) {
        return err(validationError('教学助手参数必须是对象', 'arguments'));
      }
      if (['teacherId', 'prisma', 'credentials', 'apiKey'].some((key) => Object.hasOwn(args, key))) {
        return err(validationError('教学助手不能指定账号或凭据', 'arguments'));
      }
      // Identity is supplied only by the authenticated platform task. It is
      // never taken from a model message, tool argument, or DSH workspace.
      const result = await registry.execute(name, args, { teacherId });
      return result.ok ? ok(moneyPresentation(result.value)) : result;
    },
  };
}
