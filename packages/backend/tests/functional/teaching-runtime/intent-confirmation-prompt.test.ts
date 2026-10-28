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
    expect(prompt).toContain('intentResolution=clear');
    expect(prompt).toContain('平台直接执行，执行后告知真实结果，不再要求二次确认');
    expect(prompt).toContain('intentResolution=needs_clarification');
    expect(prompt).toContain('旧待确认操作不能自动重放');
    expect(prompt).toContain('教学成果content.save/update和家长反馈草稿feedback.saveDraft/reviseDraft沿用自动保存');
    expect(prompt).toContain('不代表已核对或已发送');
    expect(prompt).toContain('自主选择保存位置、工具和正文');
    expect(prompt).toContain('不能代替教师当前指令或平台确认');
    expect(prompt).toContain('不能擅自选人');
    expect(prompt).toContain('不编造事实');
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
  it.each(['给学生记个备忘：今天讲弹簧临界，另一同学姓名不详', '别记课时，放学生信息里', '谢谢', '查询余额'])
  ('keeps storage choices and available content guidance independent of phrasing: %s', message => {
    const tools = [...definitions,
      { name: 'students.records.capture.prepare', sideEffect: 'create' as const, description: '学生档案自由记录', parameters: { type: 'object', properties: { intent: { type: 'string' } } } },
      { name: 'memos.prepare', sideEffect: 'create' as const, description: '教师待办和独立备忘', parameters: { type: 'object', properties: { intent: { type: 'string' } } } },
      { name: 'lessons.backfillGroupComplete.prepare', sideEffect: 'create' as const, description: '登记历史课程和扣课', parameters: { type: 'object', properties: { intent: { type: 'string' } } } },
      { name: 'content.save', sideEffect: 'create' as const, description: '教学成果草稿', parameters: {} },
    ];
    expect(projectTeachingModelToolDefinitions(message, tools)).toEqual(tools);
    const prompt = buildTeachingSystemPrompt({ message, tools }, '旧规则');
    expect(prompt).toContain('自主选择保存位置、工具和正文');
    expect(prompt).toContain('叙述某天上了什么课不等于要求登记出勤或扣课');
    expect(prompt).toContain('不需要同班其他学生姓名或上课起止时间');
    expect(prompt).toContain('content.save/update只能自动保存和修订learning_report/exercise生成草稿');
    expect(prompt).not.toContain('历史已上课程用historySessions');
    expect(prompt).not.toContain('不以字段缺失或格式不完整反复追问、拒绝出卡');
  });
});
