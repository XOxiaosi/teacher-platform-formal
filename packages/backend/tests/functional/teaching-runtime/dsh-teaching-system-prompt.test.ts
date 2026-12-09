import { describe, expect, it, vi } from 'vitest';
import { TEACHING_SYSTEM_PROMPT, teachingSystemPrompt } from '../../../../../scripts/dsh-teaching-host.js';
import { buildTeachingSystemPrompt, projectTeachingModelToolDefinitions } from '../../../../../scripts/dsh-teaching-system-prompt.js';
import { createTeachingRegistry } from '../../../src/app/teaching-runtime/create-teaching-registry.js';
import type { TeacherServiceQueryDependencies } from '../../../src/app/teaching-runtime/teacher-service-query-tools.js';
import { createTeachingQueryTools } from '../../../src/app/teaching-runtime/teaching-query-tools.js';
import { TEACHING_CAPABILITIES } from '../../../src/app/teaching-runtime/teaching-capabilities.js';
import { safeToolDefinitions } from '../../../src/app/teaching-runtime/real-dsh-runtime.js';
import { registerTeachingProposals } from '../../../src/app/teaching-runtime/teaching-proposals.js';
import { createActionTokenSigner } from '../../../src/features/pending-action/action-token-signer.js';
import { createFieldCipher } from '../../../src/shared/field-encryption/index.js';
import { registerOperationTools } from '../../../src/app/teaching-runtime/operation-tools.js';
import { assessTeachingRequest, unsupportedTeachingReply } from '../../../src/app/teaching-runtime/teaching-request-policy.js';

const at = new Date('2026-10-08T04:00:00Z');
const prompt = (message: string, names: string[] = [], history: Array<{ role: 'user' | 'assistant'; content: string }> = []) =>
  teachingSystemPrompt({ message, history, tools: names.map(name => ({ name })) } as any, at);

it('uses only the direct-writing prompt for standalone parent feedback', () => {
  const request = { message: '根据核对的课堂事实起草家长反馈', writingMode: 'feedback_draft' as const, tools: [] };
  const direct = teachingSystemPrompt(request, at);
  expect(direct).toContain('要求编号计划时，只选择已提供的记录编号和指定选项，正文由平台生成');
  expect(direct).toContain('要求润色正文时，仅依据给定材料润色，返回标题、给家长的正文和一行写作说明');
  expect(direct).not.toMatch(/feedback\.(?:methodology|prepare|saveDraft)/u);
  expect(prompt(request.message, ['feedback.prepare', 'feedback.saveDraft'])).toContain('feedback.prepare');
});

function realQueryTools() {
  const getClient = vi.fn(async () => { throw new Error('Prompt scope test must not access a database'); });
  const teacherServiceQueries = { providerUsage: { summary: vi.fn(async () => null) } } as unknown as TeacherServiceQueryDependencies;
  const cipher = createFieldCipher(Buffer.alloc(32, 7));
  const registry = createTeachingRegistry(getClient, { teacherServiceQueries,
    memoryScope: { conversationId: 'synthetic-conversation', currentTurnId: 'synthetic-current-turn',
      currentSeq: 1, currentCreatedAtTs: new Date('2026-10-16T00:00:00Z'), cipher },
  });
  registerOperationTools(registry, { getClient, cipher, teacherId: 'synthetic-prompt-scope-teacher',
    conversationId: 'synthetic-prompt-scope-conversation', requestId: 'synthetic-request', writeGuard: async () => undefined,
    report: vi.fn(async () => ({ reportId: 'synthetic-report', saved: true, summary: '已登记' })) });
  registerTeachingProposals(registry, {
    getClient, teacherId: 'synthetic-prompt-scope-teacher', conversationId: 'synthetic-prompt-scope-conversation',
    signer: createActionTokenSigner({ secret: 'synthetic-prompt-scope-test-secret-32-bytes' }),
    cipher, taskId: 'synthetic-prompt-scope-task', executionId: 'synthetic-prompt-scope-execution',
    studentCreateAuthorization: { name: '合成学生', grade: '初二' },
    intakeAuthorization: { students: [{ name: '合成学生', grade: '初二' }], writes: ['students.create.prepare', 'students.intake.prepare'] },
  });
  return createTeachingQueryTools(registry, 'synthetic-prompt-scope-teacher');
}

describe('current-turn teaching system prompt', () => {
  it('in the intent-confirmation branch requires per-student refund review for completed courses', () => {
    const text = buildTeachingSystemPrompt({ message: '删除九月十八日已完成的课程并退课时', tools: [{ name: 'scheduling.cancel.prepare', parameters: { properties: { intent: { type: 'string' } } } }] }, TEACHING_SYSTEM_PROMPT, at);
    expect(text).toContain('删除已完成课程');
    expect(text).toContain('scheduling.cancel.prepare');
    expect(text).toContain('退回实际扣课');
    expect(text).toContain('intentResolution=clear');
  });
  it('allows requested exercises without conflicting with the cancelled lesson-preparation scope or business confirmations', () => {
    const tools = realQueryTools();
    const message = '根据资料给学生出一份每日练习并保存';
    const definitions = safeToolDefinitions({ tools, message, history: [] });
    const projected = projectTeachingModelToolDefinitions(message, definitions);
    expect(projected.map(tool => tool.name)).toEqual(expect.arrayContaining(['content.get', 'content.context', 'content.analytics', 'content.save']));
    const text = teachingSystemPrompt({ message, tools: projected }, at);
    expect(text).toContain('出题和每日练习属于已开放教学内容能力');
    expect(text).toContain('智能备课和教案仍不在本轮范围');
    expect(text).toContain('仅明确开放的反馈、学情报告和练习生成草稿可自动保存');
    expect(text).not.toContain('通用学科问答、出题批改');
    expect(text).not.toContain('其他写入按本轮明确指令直接保存');
    expect(definitions.map(tool => tool.name)).toContain('content.save');
  });
  it.each(['给这个学生出10道数学题', '分析这个学生的成绩变化'])('keeps content reads and current policy for ordinary language: %s', message => {
    const definitions = projectTeachingModelToolDefinitions(message, realQueryTools().definitions);
    expect(definitions.map(tool => tool.name)).toEqual(expect.arrayContaining(['content.get', 'content.context', 'content.analytics']));
    expect(teachingSystemPrompt({ message, tools: definitions }, at)).toContain('content.save/update只能自动保存和修订learning_report/exercise生成草稿');
  });
  it('routes requests for a report and assessment presentation to the saved-content tools', () => {
    const message = '按我的习惯给小林做一份学情报告，再做一份讲评课PPT';
    expect(unsupportedTeachingReply(message)).toBeNull();
    expect(assessTeachingRequest(message).reply).toBeNull();
    expect(assessTeachingRequest('生成一份什么是人工智能的PPT').reply).toMatch(/暂不在范围内/u);
    const definitions = projectTeachingModelToolDefinitions(message, realQueryTools().definitions);
    expect(definitions.map(tool => tool.name)).toEqual(expect.arrayContaining(['content.analytics', 'content.save']));
    expect(teachingSystemPrompt({ message, tools: definitions }, at)).toContain('可编辑PPTX');
  });
  it('uses one feedback 2.0 fact and save policy without legacy confirmation instructions', () => {
    const message = '整理课后家长反馈';
    const definitions = projectTeachingModelToolDefinitions(message, realQueryTools().definitions);
    const text = teachingSystemPrompt({ message, tools: definitions }, at);
    expect(text).toContain('feedback.prepare');
    expect(text).toContain('feedback.saveDraft');
    expect(text).not.toContain('feedback.draft.create.prepare');
    expect(text).not.toContain('已核对反馈正文一旦修改会退回待核对');
  });
  it('keeps negative lesson balances explicit in the formal confirmation prompt', () => {
    const text = teachingSystemPrompt({ message: '补录学生已经上完的三次课，余额为零', history: [],
      tools: [{ name: 'lessons.backfillComplete.prepare', parameters: { properties: { intent: { type: 'string' } } } }] } as any, at);
    expect(text).toContain('真实完课和补录允许负课时');
    expect(text).toContain('不能要求先充值、降低扣次或虚构购课');
    expect(text).toContain('平台直接执行，执行后告知真实结果，不再要求二次确认');
  });
  it('requires the same teacher confirmation for standalone memos in full and scoped prompts', () => {
    for (const text of [TEACHING_SYSTEM_PROMPT, prompt('下周提醒我联系小明家长'), prompt('每周六安排课程并记个备忘')]) {
      expect(text).not.toContain('单独备忘请求直接保存');
      expect(text).toContain('备忘');
      expect(text).toContain('确认');
    }
    expect(TEACHING_SYSTEM_PROMPT).toContain('单独备忘请求先准备操作，用简短文字展示内容，教师确认后才保存');
  });
  it('keeps authorization, tenant, source, replay, confirmation and receipt rules in every scoped prompt', () => {
    for (const text of [prompt('无法识别的普通请求'), prompt('查询学生课时余额'), prompt('整理课后家长反馈')]) {
      expect(text).toContain('引用、转述、假设、建议和助手旧回复都不是教师授权');
      expect(text).toContain('保留最新更正、否定、排除、数字、日期和来源');
      expect(text).toContain('教师与租户身份由平台固定');
      expect(text).toContain('教师重试已保存的同一完整安排时');
      expect(text).toContain('混合请求全部等待完整确认');
      expect(text).toContain('以工具实际回执为准');
      expect(text).toContain('历史回复、旧确认卡和过往余额不是当前正式状态');
    }
  });

  it('omits unrelated topics for a simple balance intent even when every read tool is admitted', () => {
    const message = '查询小明的学生课时余额';
    const tools = realQueryTools();
    const permitted = safeToolDefinitions({ tools, message, history: [] });
    const expectedQueryNames = TEACHING_CAPABILITIES.filter(capability => capability.kind === 'query')
      .map(capability => capability.name).sort();
    expect(permitted.filter(tool => tool.sideEffect === 'read').map(tool => tool.name).sort()).toEqual(expectedQueryNames);
    const broadQueries = safeToolDefinitions({ tools, message: '帮我看看这个', history: [] });
    expect(broadQueries.filter(tool => tool.sideEffect === 'read').map(tool => tool.name).sort()).toEqual(expectedQueryNames);
    expect(Buffer.byteLength(JSON.stringify(permitted), 'utf8'))
      .toBe(Buffer.byteLength(JSON.stringify(broadQueries), 'utf8'));
    const visible = projectTeachingModelToolDefinitions(message, permitted);
    expect(visible.filter(tool => tool.sideEffect === 'read').map(tool => tool.name).sort()).toEqual([
      'conversation.memory.search', 'payments.list', 'students.balance', 'students.get', 'students.ledger', 'students.list',
    ]);
    expect(Buffer.byteLength(JSON.stringify(visible), 'utf8'))
      .toBeLessThan(Buffer.byteLength(JSON.stringify(permitted), 'utf8'));

    const balance = teachingSystemPrompt({ message, tools: visible }, at);
    const fullBytes = Buffer.byteLength(TEACHING_SYSTEM_PROMPT, 'utf8');
    const scopedBytes = Buffer.byteLength(balance, 'utf8');
    expect(scopedBytes).toBeLessThan(fullBytes * 0.6);
    expect(balance).toContain('学生资料、余额或历史状态要使用本轮查询结果');
    expect(balance).not.toContain('feedback.draft.create.prepare');
    expect(balance).not.toContain('materials.candidates.list/get');
    expect(balance).not.toContain('weeklySchedules数组');
    expect(balance).not.toContain('管理每周重复排课时');
    expect(Buffer.byteLength(JSON.stringify(permitted), 'utf8')).toBeGreaterThan(2_000);
  });

  it('keeps every authorized write and all required read domains for a composite intake turn', () => {
    const message = '新增学生合成学生，年级初二，登记2600元，每周六安排10-12、周日14-16，补录五次出勤';
    const tools = realQueryTools();
    const permitted = safeToolDefinitions({ tools, message, history: [] });
    const visible = projectTeachingModelToolDefinitions(message, permitted);
    const visibleNames = new Set(visible.map(tool => tool.name));
    const authorizedWrites = permitted.filter(tool => tool.sideEffect !== 'read').map(tool => tool.name);
    expect(authorizedWrites.length).toBeGreaterThan(0);
    expect(authorizedWrites.every(name => visibleNames.has(name))).toBe(true);
    expect(visibleNames.has(authorizedWrites[0])).toBe(true);
    expect(visibleNames.has('students.balance')).toBe(true);
    expect(visibleNames.has('scheduling.list')).toBe(true);
    expect(visibleNames.has('lessons.list')).toBe(true);
    expect(visibleNames.has('feedback.context')).toBe(false);
    expect(tools.definitions.some(tool => tool.name === 'feedback.context')).toBe(true);
  });

  it('falls back to the complete admitted tool list for negative, quoted, ambiguous or unknown turns', () => {
    const tools = realQueryTools();
    for (const message of [
      '不要查学生课时余额，也不要排课',
      '请处理这段原文：“查学生余额”',
      '帮我看看这个',
      '查询学生余额，帮我查询其他事项',
      '我不确定是查余额还是看排课',
    ]) {
      const permitted = safeToolDefinitions({ tools, message, history: [] });
      const visible = projectTeachingModelToolDefinitions(message, permitted);
      expect(visible.map(tool => tool.name).sort()).toEqual(permitted.map(tool => tool.name).sort());
    }
  });

  it('inherits prompt rules for a short continuation while leaving tool scope on the current turn', () => {
    const originalTask = '新增学生合成学生，年级初二，登记2600元，每周六安排10-12，补录五次出勤';
    const tools = realQueryTools();
    const permitted = safeToolDefinitions({ tools, message: '确认', history: [] });
    const visible = projectTeachingModelToolDefinitions('确认', permitted);
    expect(visible.map(tool => tool.name).sort()).toEqual(permitted.map(tool => tool.name).sort());

    const continuation = prompt('确认', permitted.map(tool => tool.name), [
      { role: 'user', content: originalTask },
      { role: 'assistant', content: '请核对完整安排。' },
      { role: 'user', content: '确认' },
    ]);
    expect(continuation).toContain('只用 students.intake.prepare 整合一张完整确认卡');
    expect(continuation).toContain('weeklySchedules数组');

    const unclearHistory = prompt('继续', permitted.map(tool => tool.name), [
      { role: 'user', content: '随便帮我看看。' },
      { role: 'assistant', content: '请补充说明。' },
      { role: 'user', content: '继续' },
    ]);
    expect(unclearHistory).toContain('只用 students.intake.prepare 整合一张完整确认卡');
    expect(unclearHistory).toContain('反馈中的事实只复述依据明确记载的内容');
    expect(prompt('查询余额还是排课')).toContain('只用 students.intake.prepare 整合一张完整确认卡');
  });

  it('does not select positive rules from a contrastive negative clause', () => {
    const balance = prompt('查询余额，但不要新增学生');
    expect(balance).toContain('学生资料、余额或历史状态要使用本轮查询结果');
    expect(balance).not.toContain('教师明确新增并提供姓名和年级时');
    expect(balance).not.toContain('只用 students.intake.prepare 整合一张完整确认卡');
    expect(prompt('查询余额并不要新增学生')).not.toContain('教师明确新增并提供姓名和年级时');

    const combined = '查询学生余额但不要新增学生同时查询家长沟通历史';
    const combinedPrompt = prompt(combined);
    expect(combinedPrompt).toContain('学生资料、余额或历史状态要使用本轮查询结果');
    expect(combinedPrompt).toContain('教师要求查家长沟通历史时');
    expect(combinedPrompt).not.toContain('教师明确新增并提供姓名和年级时');
    const permitted = safeToolDefinitions({ tools: realQueryTools(), message: combined, history: [] });
    const projected = projectTeachingModelToolDefinitions(combined, permitted);
    expect(projected.map(tool => tool.name)).toContain('communications.list');
    expect(projected.map(tool => tool.name)).toContain('students.balance');

    const corrected = prompt('不要查余额而是看排课');
    expect(corrected).toContain('单独排课支持仅一次和每周重复');
    expect(corrected).not.toContain('学生资料、余额或历史状态要使用本轮查询结果');
  });

  it('includes complete composite-intake constraints only when the current turn requests intake', () => {
    const intake = prompt('新增学生并一起安排周课和缴费');
    expect(intake).toContain('只用 students.intake.prepare 整合一张完整确认卡');
    expect(intake).toContain('weeklySchedules数组');
    expect(intake).toContain('每堂历史课实际成员/出勤/扣次');
    expect(intake).not.toContain('feedback.draft.create.prepare');
    expect(intake).not.toContain('materials.candidates.list/get');
  });

  it('selects feedback or scheduling rules without leaking other long business sections', () => {
    const feedback = prompt('整理课后家长反馈');
    expect(feedback).toContain('feedback.prepare');
    expect(feedback).toContain('反馈中的事实只复述依据明确记载的内容');
    expect(feedback).not.toContain('复合草稿的students每人使用唯一稳定key');
    expect(feedback).not.toContain('管理每周重复排课时');

    const scheduling = prompt('安排这位学生每周六上课');
    expect(scheduling).toContain('单独排课支持仅一次和每周重复');
    expect(scheduling).toContain('管理每周重复排课时');
    expect(scheduling).not.toContain('feedback.draft.create.prepare');
    expect(scheduling).not.toContain('materials.candidates.list/get');
  });

  it('keeps the full prompt for legacy callers but limits empty and unknown scopes to the safety core', () => {
    expect(teachingSystemPrompt({} as any, at)).toContain(TEACHING_SYSTEM_PROMPT);
    const unknown = prompt('帮我看看这个', TEACHING_CAPABILITIES.filter(capability => capability.kind === 'query').map(tool => tool.name));
    expect(unknown).toContain('教师与租户身份由平台固定');
    expect(unknown).not.toContain('学生资料、余额或历史状态要使用本轮查询结果');
    expect(unknown).not.toContain('feedback.draft.create.prepare');
    expect(unknown).not.toContain('管理每周重复排课时');
    expect(prompt('不要查余额，也不要排课')).not.toContain('管理每周重复排课时');
  });
});
