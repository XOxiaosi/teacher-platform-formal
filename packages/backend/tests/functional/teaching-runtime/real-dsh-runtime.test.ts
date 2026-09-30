import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRealDshTeachingRuntime, DSH_PINNED_COMMIT, safeToolDefinitions } from '../../../src/app/teaching-runtime/real-dsh-runtime.js';

afterEach(() => vi.unstubAllEnvs());

describe('real DSH teaching runtime configuration gate', () => {
  it('hands the reported follow-up the group proposal instead of a read-only tool list', () => {
    const definitions = [
      { name: 'students.list', sideEffect: 'read' as const, description: '学生', parameters: {} },
      { name: 'students.create.prepare', sideEffect: 'create' as const, description: '建档', parameters: { type: 'object', properties: {} } },
      { name: 'lessons.backfillMemberZero.prepare', sideEffect: 'create' as const, description: '小班补录', parameters: { type: 'object', properties: {} } },
    ];
    const tools = { definitions, execute: async () => ({ ok: true as const, value: null }) };
    const history = [
      { role: 'user' as const, content: '还有个学生周璐冰，高一，加入朱翔的三次历史小班，只记出勤不扣课' },
      { role: 'assistant' as const, content: '目前没有建档和补录工具。' },
      { role: 'user' as const, content: '9月第一周、第二周、第四周周六上午10点到12点' },
    ];
    const message = '这节课的原定日期是每周六的上午十点到12点，周璐冰同学他9月的第一周就已经来了，朱翔是第二周才来的，你直接加学生、加课、补录';
    expect(safeToolDefinitions({ tools, history, message }).map(tool => tool.name))
      .toEqual(['students.list', 'lessons.backfillMemberZero.prepare']);
  });
  it('stays unavailable when the fixed source tree or credential is absent', () => {
    vi.stubEnv('DEEPSEEK_API_KEY', '');
    const driver = createRealDshTeachingRuntime({ runtimeRoot: '/tmp/missing-dsh-runtime', apiKeyFile: '/tmp/missing-deepseek.env' });
    expect(driver.availability).toBe('unavailable');
  });

  it('reports ready only when the DSH AgentLoop source, host bridge, and key file exist', async () => {
    vi.stubEnv('DEEPSEEK_API_KEY', '');
    const root = await mkdtemp(join(tmpdir(), 'teacher-platform-dsh-'));
    const keyFile = join(root, 'deepseek.env');
    const hostScript = join(root, 'host.ts');
    const sessionRoot = join(root, 'sessions');
    try {
      await mkdir(join(root, 'packages/core/agent-loop/src'), { recursive: true });
      await mkdir(join(root, 'node_modules/tsx'), { recursive: true });
      await writeFile(join(root, 'packages/core/agent-loop/src/index.ts'), 'export default {}\n');
      await writeFile(join(root, 'node_modules/tsx/package.json'), '{"name":"tsx"}\n');
      await writeFile(hostScript, '');
      await writeFile(keyFile, 'DEEPSEEK_API_KEY=sk-test-value\n');
      const options = { runtimeRoot: root, apiKeyFile: keyFile, hostScript, sessionRoot };
      const driver = createRealDshTeachingRuntime({ ...options, gitHeadReader: () => DSH_PINNED_COMMIT });
      expect(driver.availability).toBe('ready');
      expect(driver.runtimeVersion).toBe('dsh-v1');
      expect(createRealDshTeachingRuntime({ ...options, gitHeadReader: () => 'changed-commit' }).availability).toBe('unavailable');
      expect(createRealDshTeachingRuntime({ ...options, gitHeadReader: () => { throw new Error('no git'); } }).availability).toBe('unavailable');
      // The default reader actually invokes Git; a source-shaped directory
      // without repository metadata cannot pretend to be the pinned checkout.
      expect(createRealDshTeachingRuntime(options).availability).toBe('unavailable');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
