import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { DshHostRunRequest } from '../../../src/app/teaching-runtime/dsh-adapter-contract.js';

describe('DSH oversized current user-message recovery', () => {
  it('extracts a complete single current message through budgeted compaction and retries without changing raw source', async () => {
    const runtimeRoot = resolve(process.cwd(), '..', '..', '..', 'teacher-platform-dsh-runtime');
    await expect(stat(join(runtimeRoot, 'vendor', 'cordis', 'src', 'index.ts'))).resolves.toBeDefined();
    const sessionRoot = await mkdtemp(join(tmpdir(), 'teacher-dsh-current-message-'));
    const message = '原始任务开头：请新增学生名单，前两人是高一物理，周六10-12；后两人是高三物理，周日14-16；第二人9月20日缴10次2600元，每次260元，只登记她的五次出勤，排除同音写法甲和乙。'
      + '课堂记录🙂'.repeat(12_000) + '原始任务结尾：姓名映射仍未确认，不得按助手猜测写入。';
    const readTools = ['students.get', 'students.list', 'students.balance', 'students.ledger', 'payments.list',
      'scheduling.list', 'scheduling.rules.list', 'lessons.list', 'students.records.list', 'communications.list',
      'feedback.context', 'feedback.list', 'materials.candidates.list', 'memos.list', 'teacher.help']
      .map(name => ({ name, description: `合成工具${name}`, sideEffect: 'read',
        parameters: { type: 'object', properties: {}, additionalProperties: false } }));
    const request: DshHostRunRequest = {
      sessionId: 'synthetic-long-current-message', sessionRoot, executionId: 'synthetic-current-execution', resume: false,
      message, model: 'synthetic-local-only', history: [],
      budget: { model: 'synthetic-local-only', version: 1, maxInputTokens: 20_000, maxOutputTokens: 1_000 }, tools: readTools,
    };
    try {
      const testScript = `
        import { join } from 'node:path';
        import { readdir, readFile } from 'node:fs/promises';
        import { pathToFileURL } from 'node:url';
        process.stdin.setEncoding('utf8');
        let input = '';
        for await (const chunk of process.stdin) input += chunk;
        const { hostPath, runtimeRoot, request } = JSON.parse(input);
        const { runDshHost, createHostToolBridge } = await import(pathToFileURL(hostPath).href);
        const observedRequests = [];
        let providerMainCalls = 0;
        const moduleCache = new Map();
        const load = async relativePath => {
          if (relativePath === 'packages/llm/llm-deepseek/src/index.ts') {
            const llm = await load('packages/llm/llm/src/index.ts');
            return { name: 'synthetic-deepseek-provider', inject: ['llm'], apply(ctx) {
              class OfflineAdapter extends llm.LlmAdapter {
                async *stream(options) {
                  observedRequests.push(options);
                  if (options.purpose !== 'compaction' && providerMainCalls++ === 0) {
                    yield { type: 'finish', reason: { kind: 'error', failure: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'synthetic provider context limit' } } };
                    return;
                  }
                  const source = options.messages.flatMap(message => message.content
                    .flatMap(block => block.type === 'text' ? [block.text] : [])).join('\\n');
                  const retained = ['前两人是高一物理', '周六10-12', '后两人是高三物理', '周日14-16', '第二人9月20日', '缴10次2600元', '每次260元', '只登记她的五次出勤',
                    '排除同音写法甲和乙', '姓名映射仍未确认'].filter(fact => source.includes(fact));
                  const text = options.purpose === 'compaction' ? '来源事实：' + (retained.join('；') || '本片段无新增事实。')
                    : '单条长任务已安全整理并完成重试。';
                  yield { type: 'block-start', index: 0, blockType: 'text' };
                  yield { type: 'text-delta', index: 0, text };
                  yield { type: 'block-end', index: 0, block: { type: 'text', text } };
                  yield { type: 'usage', usage: { inputTokens: 80, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 100 } };
                  yield { type: 'finish', reason: { kind: 'stop' } };
                }
              }
              ctx.llm.registerAdapter(['deepseek-official'], new OfflineAdapter());
            } };
          }
          if (!moduleCache.has(relativePath)) moduleCache.set(relativePath, import(pathToFileURL(join(runtimeRoot, relativePath)).href));
          return moduleCache.get(relativePath);
        };
        const budgetFrames = [];
        const createBudgetBridge = activeRequest => {
          let activeBridge;
          activeBridge = createHostToolBridge(activeRequest, frame => {
            budgetFrames.push(frame);
            if (frame.type === 'budget_reserve' || frame.type === 'budget_settle') queueMicrotask(() => activeBridge.receive({
              type: 'budget_result', phase: frame.type === 'budget_reserve' ? 'reserve' : 'settle',
              sessionId: frame.sessionId, executionId: frame.executionId, callId: frame.callId, ok: true,
            }));
          });
          return activeBridge;
        };
        const bridge = createBudgetBridge(request);
        try {
          const result = await runDshHost(runtimeRoot, request, bridge, load);
          const compaction = observedRequests.filter(options => options.purpose === 'compaction');
          const main = observedRequests.filter(options => options.purpose !== 'compaction');
          const sourceInput = compaction.flatMap(options => options.messages.flatMap(message =>
            message.content.flatMap(block => block.type === 'text' ? [block.text] : []))).join('\\n');
          const firstMainInput = main[0].messages.flatMap(message => message.content.flatMap(block => block.type === 'text' ? [block.text] : [])).join('\\n');
          const mainInput = main.slice(1).flatMap(options => options.messages.flatMap(message =>
            message.content.flatMap(block => block.type === 'text' ? [block.text] : []))).join('\\n');
          const walk = async dir => (await Promise.all((await readdir(dir, { withFileTypes: true })).map(entry =>
            entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]))).flat();
          const logPath = (await walk(request.sessionRoot)).find(path => path.endsWith('.jsonl'));
          if (!logPath) throw new Error('synthetic session did not persist a JSONL event log');
          const persisted = (await readFile(logPath, 'utf8')).trim().split(/\\r?\\n/).slice(1).map(JSON.parse);
          const raw = persisted.find(event => event.type === 'user/message' && event.data?.teachingExecutionId === request.executionId);
          const rawMessage = raw?.data?.message ?? raw?.data;
          const rawText = (rawMessage?.content ?? []).filter(block => block.type === 'text').map(block => block.text).join('');
          const summary = persisted.find(event => event.type === 'compaction/summary' && event.data?.shadowedSeqs?.includes(raw?.seq));
          const checkpoint = persisted.find(event => event.type === 'user/message' && event.data?.source?.plugin === 'compact'
            && event.sourceEventSeqs?.includes(raw?.seq));
          const observedBeforeResume = observedRequests.length;
          const resumeRequest = { ...request, resume: true, executionId: 'synthetic-resume-execution', message: '继续',
          history: [{ role: 'user', content: request.message }, { role: 'assistant', content: result.reply }, { role: 'user', content: '继续' }] };
          const resumeBridge = createBudgetBridge(resumeRequest);
          let resumed;
          try { resumed = await runDshHost(runtimeRoot, resumeRequest, resumeBridge, load); }
          finally { resumeBridge.close(); }
          const resumeMain = observedRequests.slice(observedBeforeResume).find(options => options.purpose !== 'compaction');
          const resumePrompt = resumeMain?.messages.flatMap(message => message.content
            .flatMap(block => block.type === 'text' ? [block.text] : [])).join('\\n') ?? '';
          process.stdout.write(JSON.stringify({ result, resumed, resumePrompt, resumeVisibleTools: resumeMain?.tools?.map(tool => tool.name) ?? [],
            admittedToolNames: request.tools.map(tool => tool.name.replaceAll('.', '_')), compactionCalls: compaction.length, mainCalls: main.length,
            sourceInput, mainInput, firstMainInput, rawAppendPreserved: rawText === request.message, sourceSummaryIncludesCurrent: Boolean(summary),
            checkpointIncludesCurrent: Boolean(checkpoint), visibleTools: main[0]?.tools?.map(tool => tool.name) ?? [], budgetFrames }));
        } finally { bridge.close(); }
      `;
      const hostPath = fileURLToPath(new URL('../../../../../scripts/dsh-teaching-host.ts', import.meta.url));
      const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', testScript], {
        cwd: runtimeRoot, input: JSON.stringify({ hostPath, runtimeRoot, request }), encoding: 'utf8',
        timeout: 60_000, maxBuffer: 8 * 1024 * 1024,
      });
      expect(child.status, child.stderr || child.error?.message).toBe(0);
      const output = JSON.parse(child.stdout);
      expect(output.result.outcome).toBe('completed');
      expect(output.result.reply).toContain('安全整理并完成重试');
      expect(output.resumed.outcome).toBe('completed');
      expect(output.resumePrompt).toContain('只用 students.intake.prepare 整合一张完整确认卡');
      expect(output.resumePrompt).toContain('weeklySchedules数组');
      expect(output.resumeVisibleTools.sort()).toEqual(output.admittedToolNames.sort());
      expect(output.compactionCalls).toBeGreaterThan(1);
      expect(output.mainCalls).toBe(2);
      expect(output.firstMainInput).toContain(message);
      expect(output.sourceInput).toContain('原始任务开头');
      expect(output.sourceInput).toContain('原始任务结尾');
      expect(output.sourceInput).toContain('前两人是高一物理');
      expect(output.sourceInput).toContain('周六10-12');
      expect(output.sourceInput).toContain('后两人是高三物理');
      expect(output.sourceInput).toContain('周日14-16');
      expect(output.sourceInput).toContain('2600元');
      expect(output.sourceInput).toContain('排除同音写法甲和乙');
      expect(output.mainInput).toContain('第二人9月20日');
      expect(output.mainInput).toContain('前两人是高一物理');
      expect(output.mainInput).toContain('周六10-12');
      expect(output.mainInput).toContain('后两人是高三物理');
      expect(output.mainInput).toContain('周日14-16');
      expect(output.mainInput).toContain('缴10次2600元');
      expect(output.mainInput).toContain('每次260元');
      expect(output.mainInput).toContain('只登记她的五次出勤');
      expect(output.mainInput).toContain('排除同音写法甲和乙');
      expect(output.mainInput).toContain('姓名映射仍未确认');
      expect(output.mainInput).not.toContain(message);
      expect(output.rawAppendPreserved).toBe(true);
      expect(output.sourceSummaryIncludesCurrent).toBe(true);
      expect(output.checkpointIncludesCurrent).toBe(true);
      expect(output.visibleTools).toEqual(expect.arrayContaining(['students_balance', 'students_list', 'payments_list',
        'scheduling_list', 'lessons_list', 'students_records_list']));
      expect(output.visibleTools).not.toContain('feedback_context');
      expect(output.visibleTools).not.toContain('materials_candidates_list');
      expect(output.visibleTools).not.toContain('memos_list');
      expect(output.visibleTools).not.toContain('teacher_help');
      const reservations = output.budgetFrames.filter((frame: any) => frame.type === 'budget_reserve');
      const settlements = output.budgetFrames.filter((frame: any) => frame.type === 'budget_settle');
      expect(reservations.length).toBeGreaterThan(1);
      expect(settlements).toHaveLength(reservations.length);
      expect(settlements.filter((frame: any) => frame.usage === null)).toHaveLength(1);
      expect(settlements.filter((frame: any) => frame.usage !== null).every((frame: any) => frame.usage?.promptTokens === 80 && frame.usage?.completionTokens === 20)).toBe(true);
    } finally {
      await rm(sessionRoot, { recursive: true, force: true });
    }
  });
});
