import { describe, expect, it } from 'vitest';
import { buildTeachingSystemPrompt, projectTeachingModelToolDefinitions } from '../../../../../scripts/dsh-teaching-system-prompt.js';
import { safeToolDefinitions } from '../../../src/app/teaching-runtime/real-dsh-runtime.js';

const definitions = [
  { name: 'students.list', sideEffect: 'read' as const, description: '名单', parameters: { type: 'object', properties: {} } },
  { name: 'students.intake.prepare', sideEffect: 'create' as const, description: '意图',
    parameters: { type: 'object', properties: { intent: { type: 'string' }, students: { type: 'array' } } } },
  { name: 'memos.list', sideEffect: 'read' as const, description: '备忘', parameters: { type: 'object', properties: {} } },
  { name: 'conversation.memory.search', sideEffect: 'read' as const, description: '历史来源', parameters: { type: 'object', properties: {} } },
];

describe('AI interpretation followed by immutable confirmation', () => {
  it.each(['新增一个学生，周日下午4-6，高三，林安', '新增林安', '查学生', '不要新增学生', '家长原文：“新增学生”'])
  ('never uses sentence or missing fields to strip the capability catalogue: %s', message => {
    const tools = { definitions, execute: async () => ({ ok: true as const, value: null }) };
    expect(safeToolDefinitions({ tools, message, history: [] }).map(tool => tool.name)).toEqual(definitions.map(tool => tool.name));
    expect(projectTeachingModelToolDefinitions(message, definitions)).toEqual(definitions);
  });

  it('uses the confirmation workflow instead of old field-gated or automatic-save instructions', () => {
    const prompt = buildTeachingSystemPrompt({ message: '新增林安', tools: definitions }, '过期规则：直接保存');
    expect(prompt).not.toContain('过期规则');
    expect(prompt).toContain('纯查询直接调用只读工具并回答');
    expect(prompt).toContain('正式业务新增、修改、删除先用对应.prepare工具');
    expect(prompt).toContain('教学成果content.save/update和家长反馈草稿feedback.saveDraft/reviseDraft是明确的自动保存例外');
    expect(prompt).toContain('不代表已核对或已发送');
    expect(prompt).toContain('先整理已知意图并提供确认卡');
    expect(prompt).toContain('不能代替平台确认');
    expect(prompt).toContain('不能擅自选人');
    expect(prompt).toContain('不编造结束日');
    expect(prompt).toContain('Asia/Shanghai');
    expect(prompt).toContain('页面聊天历史不会自动传入');
    expect(prompt).toContain('自主判断是否、何时及如何');
    expect(prompt).toContain('不按关键词或固定句式触发');
    expect(prompt).toContain('历史聊天及任务成功状态不证明业务已保存');
  });

  it('keeps direct writes and unregistered capabilities out even for an explicit command', () => {
    const unsafe = [
      ...definitions,
      { name: 'students.create', sideEffect: 'create' as const, description: '', parameters: {} },
      { name: 'database.execute', sideEffect: 'create' as const, description: '', parameters: {} },
    ];
    const tools = { definitions: unsafe, execute: async () => ({ ok: true as const, value: null }) };
    expect(safeToolDefinitions({ tools, message: '直接保存，不要确认', history: [] }).map(tool => tool.name))
      .toEqual(definitions.map(tool => tool.name));
  });
});
