import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ConfirmationTurnDto, ObjectReferenceDto, ToolTurnDto } from '../../api/conversations';
import { TurnContent } from './TurnContent';
import { intentSummary } from '../../../../backend/src/app/teaching-runtime/deferred-intent-format';

const newerActionCases: Array<[string, ConfirmationTurnDto['target']['type'], string | null, string | null]> = [
  ['scheduling.rule.setEnabled', 'RecurrenceRule', '#/schedules', '查看课表'],
  ['scheduling.rule.replaceFrom', 'RecurrenceRule', '#/schedules', '查看课表'],
  ['scheduling.rule.endFrom', 'RecurrenceRule', '#/schedules', '查看课表'],
  ['scheduling.restore', 'Schedule', '#/schedules', '查看课表'],
  ['materials.candidate.update', 'CaptureCandidate', '#/captures', '查看待核对材料'],
  ['teacher.preferences.update', 'TeacherPreference', '#/settings/studio', '查看教学偏好'],
  ['scheduling.complete', 'Schedule', '#/schedules', '核对出勤与课时'],
  ['lessons.correctStatus', 'Lesson', '#/schedules', '核对出勤与课时'],
  ['lessons.updateStatus', 'Lesson', '#/schedules', '查看课表'],
  ['communications.create', 'Student', '#/students/student-communication-target', '查看家长沟通记录'],
];

describe('assistant turn presentation', () => {
  it('shows verified auto-save results without exposing a prepare operation as saved', () => {
    const turn: ToolTurnDto = { id: 'auto-1', conversationId: 'c1', kind: 'tool', toolCallId: 'call-1',
      toolName: 'students.records.capture.prepare', displayName: '教学记录', sideEffect: 'create', status: 'success',
      inputSummary: {}, resultSummary: '教学记录已保存', references: [{ type: 'Student', id: 's1', label: '查看学生', route: '/students/s1' }],
      error: null, createdAt: '2026-10-08T00:00:00Z' };
    const view = render(<TurnContent turn={turn} />);
    expect(screen.queryByText('教学记录已保存')).not.toBeInTheDocument();
    view.rerender(<TurnContent turn={{ ...turn, eventKind: 'agent_auto_save_result' }} />);
    expect(screen.getByText('教学记录已保存')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '查看学生' })).toHaveAttribute('href', '#/students/s1');
    expect(screen.queryByRole('button', { name: '确认' })).not.toBeInTheDocument();
    view.rerender(<TurnContent turn={{ ...turn, eventKind: 'agent_auto_save_result', status: 'failed' }} />);
    expect(screen.queryByText('教学记录已保存')).not.toBeInTheDocument();
  });
  it('leaves message timestamps to the conversation group', () => {
    const createdAt = '2026-10-07T09:00:00Z';
    const { container } = render(<>
      <TurnContent turn={{ id: 'u1', conversationId: 'c1', kind: 'user', content: '查询课程', inputSource: 'text', createdAt }} />
      <TurnContent turn={{ id: 'a1', conversationId: 'c1', kind: 'assistant', content: '课程已查询。', references: [], createdAt }} />
    </>);
    expect(container.querySelector('.assistant-turn-user time')).toBeNull();
    expect(container.querySelector('.assistant-turn-assistant time')).toBeNull();
    expect(container.querySelectorAll('time')).toHaveLength(0);
  });

  it('renders headings and tables instead of exposing markdown markers', () => {
    render(<TurnContent turn={{
      id: 'turn-1', conversationId: 'conversation-1', kind: 'assistant',
      content: '已查询完毕，说明如下。\n\n## 结果\n\n| 项目 | 状态 |\n| --- | --- |\n| 课次 | 待确认 |',
      createdAt: '2026-09-15T12:00:00Z', references: [],
    }} />);
    expect(screen.getByRole('heading', { name: '结果' })).toBeInTheDocument();
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.queryByText('## 结果')).not.toBeInTheDocument();
  });

  it('folds a repeated generated result inside one assistant turn', () => {
    const result = '已查询完毕，说明如下。\n\n## 结果\n\n内容已核对。';
    render(<TurnContent turn={{
      id: 'turn-2', conversationId: 'conversation-1', kind: 'assistant',
      content: `${result}\n\n${result}`, createdAt: '2026-09-15T12:00:00Z', references: [],
    }} />);
    expect(screen.getAllByRole('heading', { name: '结果' })).toHaveLength(1);
    expect(screen.getByText('（重复结果已折叠，以上结论保留一次。）')).toBeInTheDocument();
  });

  it('does not render the persisted presentation summary a second time', () => {
    const content = '已查询完毕，说明如下。';
    render(<TurnContent turn={{
      id: 'turn-3', conversationId: 'conversation-1', kind: 'assistant', content,
      createdAt: '2026-09-15T12:00:00Z', references: [],
      presentation: { schemaVersion: 1, summary: content, sections: [], references: [], actions: [] },
    }} />);
    expect(screen.getAllByText(content)).toHaveLength(1);
  });

  it('keeps historical or expired confirmations read-only', () => {
    render(<TurnContent turn={{
      id: 'confirmation-1', conversationId: 'conversation-1', kind: 'confirmation', actionId: 'old-action', actionName: 'scheduling.create',
      target: { type: 'Schedule', id: 'schedule-1' }, beforeSummary: null, afterSummary: '旧的排课提案', parameterSummary: {},
      status: 'pending', expiresAt: '2020-01-01T00:00:00Z', actionToken: 'not-rendered', error: null, createdAt: '2026-09-15T12:00:00Z',
    }} />);
    expect(screen.getByText('这项确认已过期，请重新核对后提出。')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '确认保存' })).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('not-rendered');
  });

  it.each(newerActionCases)('shows and resolves the %s confirmation', (actionName, targetType, href, label) => {
    const turn: ConfirmationTurnDto = {
      id: `confirmation-${actionName}`, conversationId: 'conversation-1', kind: 'confirmation', actionId: 'private-action-id', actionName,
      target: { type: targetType, id: actionName === 'communications.create' ? 'student-communication-target' : 'private-target-id' },
      beforeSummary: null, afterSummary: '已核对的合成变更', parameterSummary: {}, status: 'pending',
      expiresAt: '2099-01-01T00:00:00Z', actionToken: 'private-confirmation-token', error: null, createdAt: '2026-10-02T00:00:00Z',
    };
    const { rerender } = render(<TurnContent turn={turn} confirmation={{ onConfirm: () => {} }} />);
    expect(screen.getByRole('button', { name: '确认' })).toBeInTheDocument();
    rerender(<TurnContent turn={{ ...turn, status: 'consumed', actionToken: null }} confirmation={{ receipt: '合成回执：已保存。' }} />);
    expect(screen.getByText('合成回执：已保存。')).toBeInTheDocument();
    if (href && label) expect(screen.getByRole('link', { name: label })).toHaveAttribute('href', href);
    else expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('private-target-id');
    expect(document.body.textContent).not.toContain('private-confirmation-token');
  });

  it('rejects an unknown action and leaves cancelled confirmations without a destination', () => {
    const turn: ConfirmationTurnDto = {
      id: 'unknown-action', conversationId: 'conversation-1', kind: 'confirmation', actionId: 'unknown-id', actionName: 'students.delete',
      target: { type: 'Student', id: 'private-student-id' }, beforeSummary: null, afterSummary: '删除学生', parameterSummary: {},
      status: 'pending', expiresAt: '2099-01-01T00:00:00Z', actionToken: 'secret-token', error: null, createdAt: '2026-10-02T00:00:00Z',
    };
    const { rerender } = render(<TurnContent turn={turn} />);
    expect(screen.queryByRole('button', { name: '确认' })).not.toBeInTheDocument();
    expect(screen.getByText('这项变更暂时无法确认，请重新提出要求。')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    rerender(<TurnContent turn={{ ...turn, actionName: 'scheduling.rule.setEnabled', status: 'cancelled', actionToken: null }} />);
    expect(screen.getByText('该操作已取消。不会写入资料。')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('secret-token');
    expect(document.body.textContent).not.toContain('private-student-id');
  });

  it.each(['pending', 'consumed'] as const)('keeps a test-only %s confirmation read-only and avoids claiming it was saved', (status) => {
    render(<TurnContent testOnlyMode turn={{
      id: `test-only-${status}`, conversationId: 'conversation-1', kind: 'confirmation', actionId: 'test-only-action', actionName: 'scheduling.create',
      target: { type: 'Schedule', id: 'test-only-schedule' }, beforeSummary: null, afterSummary: '周三 16:00 安排课程', parameterSummary: {},
      status, expiresAt: '2099-01-01T00:00:00Z', actionToken: status === 'pending' ? 'unexposed-action-token' : null, error: null, createdAt: '2026-09-20T12:00:00Z',
    }} />);
    expect(screen.getByRole('heading', { name: '无法核实保存状态' })).toBeInTheDocument();
    expect(screen.getByText('当前教学 AI 未启用正式服务，无法核实此项变更是否已保存。请在课表或相关资料中确认实际状态。')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '确认' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '查看课表' })).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/演示|样板|合成/);
    expect(document.body.textContent).not.toContain('unexposed-action-token');
  });

  it('shows a saved student result with a student route and no raw identifier', () => {
    render(<TurnContent turn={{
      id: 'tool-1', conversationId: 'conversation-1', kind: 'tool', toolCallId: 'call-1', toolName: 'students.create',
      displayName: '登记学生', sideEffect: 'create', status: 'success', inputSummary: {}, resultSummary: '学生小明已保存。',
      references: [{ type: 'Student', id: 'student-private-id', label: '小明', route: '/students/student-private-id' }], error: null,
      createdAt: '2026-09-15T12:00:00Z',
    }} />);
    expect(screen.getByText('学生小明已保存。')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '查看学生' })).toHaveAttribute('href', '#/students/student-private-id');
    expect(document.body.textContent).not.toContain('student-private-id');
  });

  it('hides internal read outputs and presents a successful write as an outcome without its raw tool payload', () => {
    const tool = {
      id: 'tool-private', conversationId: 'conversation-1', kind: 'tool' as const, toolCallId: 'private-call',
      toolName: 'students.create', displayName: '工具返回', sideEffect: 'read' as const, status: 'success' as const,
      inputSummary: { privateId: 'private-input' }, resultSummary: '{"studentId":"private-id","debug":"internal-result"}',
      references: [{ type: 'Student' as const, id: 'private-id', label: '查看学生', route: '/students/private-id' }],
      error: null, createdAt: '2026-10-03T00:00:00Z',
    };
    const view = render(<TurnContent turn={tool} />);
    expect(screen.queryByRole('article')).not.toBeInTheDocument();
    view.rerender(<TurnContent turn={{ ...tool, sideEffect: 'create' }} />);
    expect(screen.getByText('操作已完成，请查看相关资料核对结果。')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '查看学生' })).toHaveAttribute('href', '#/students/private-id');
    expect(document.body.textContent).not.toMatch(/private-|internal-result|工具返回|students.create/);
    view.rerender(<TurnContent turn={{ ...tool, sideEffect: 'create', status: 'failed' }} />);
    expect(screen.queryByText(/操作已完成/)).not.toBeInTheDocument();
    view.rerender(<TurnContent turn={{ ...tool, sideEffect: 'create', toolName: 'students.create.prepare' }} />);
    expect(screen.queryByRole('article')).not.toBeInTheDocument();
    expect(screen.queryByText(/操作已完成/)).not.toBeInTheDocument();
    view.rerender(<TurnContent turn={{ ...tool, sideEffect: 'create', resultSummary: '[已保存] 学生资料已登记。' }} />);
    expect(screen.getByText('[已保存] 学生资料已登记。')).toBeInTheDocument();
  });

  it('routes confirmed payment and memo receipts to existing workspace pages', () => {
    render(<TurnContent turn={{
      id: 'confirmation-result', conversationId: 'conversation-1', kind: 'tool', toolCallId: '',
      toolName: 'confirmation.result', displayName: '确认操作结果', sideEffect: 'read', status: 'success',
      inputSummary: {}, resultSummary: '缴费记录已保存，备忘已完成。',
      references: [
        { type: 'Payment', id: 'payment-id', label: '打开缴费记录', route: 'finance' },
        { type: 'Memo', id: 'memo-id', label: '打开今日工作台', route: 'today' },
      ], error: null, eventKind: 'pending_action_confirmation_result', createdAt: '2026-09-30T12:00:00Z',
    }} />);
    expect(screen.getByRole('link', { name: '打开缴费记录' })).toHaveAttribute('href', '#/finance');
    expect(screen.getByRole('link', { name: '打开今日工作台' })).toHaveAttribute('href', '#/today');
  });

  it('routes references by their real object pages and hides IDs or credential-like labels', () => {
    const references: ObjectReferenceDto[] = [
      { type: 'Payment', id: 'payment-private-id', label: 'payment-private-id', route: '/payments/payment-private-id' },
      { type: 'Memo', id: 'memo-private-id', label: '打开今日工作台', route: '/memos/memo-private-id' },
      { type: 'Student', id: 'student-private-id', label: 'student-private-id', route: '/unsupported/student-private-id' },
    ];
    render(<TurnContent turn={{
      id: 'safe-reference-turn', conversationId: 'conversation-1', kind: 'assistant', content: '已保存。',
      createdAt: '2026-10-02T00:00:00Z', references,
    }} />);
    expect(screen.getByRole('link', { name: '查看缴费记录' })).toHaveAttribute('href', '#/finance');
    expect(screen.getByRole('link', { name: '打开今日工作台' })).toHaveAttribute('href', '#/today');
    expect(screen.getByRole('link', { name: '查看学生资料' })).toHaveAttribute('href', '#/students/student-private-id');
    for (const value of ['payment-private-id', 'memo-private-id', 'student-private-id']) {
      expect(document.body.textContent).not.toContain(value);
    }
  });

  it('renders a feedback draft confirmation with a feedback destination', () => {
    render(<TurnContent turn={{
      id: 'feedback-confirmation', conversationId: 'conversation-1', kind: 'confirmation', actionId: 'feedback-action',
      actionName: 'feedback.draft.create', target: { type: 'ParentFeedback', id: 'proposal:feedback-action' },
      beforeSummary: '尚未保存', afterSummary: '将创建家长反馈草稿，保存后仍待教师核对，不会发送', parameterSummary: {},
      status: 'pending', expiresAt: '2099-01-01T00:00:00Z', actionToken: 'hidden-token', error: null, createdAt: '2026-09-30T00:00:00Z',
    }} />);
    expect(screen.getByRole('heading', { name: '确认变更' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '确认' })).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('hidden-token');
  });

  it('routes a saved feedback draft confirmation to the feedback page', () => {
    render(<TurnContent turn={{
      id: 'feedback-confirmation-saved', conversationId: 'conversation-1', kind: 'confirmation', actionId: 'feedback-action-saved',
      actionName: 'feedback.draft.create', target: { type: 'ParentFeedback', id: 'proposal:feedback-action' },
      beforeSummary: null, afterSummary: '家长反馈草稿已保存，待教师核对', parameterSummary: {},
      status: 'consumed', expiresAt: '2099-01-01T00:00:00Z', actionToken: null, error: null, createdAt: '2026-09-30T00:00:00Z',
    }} />);
    expect(screen.getByRole('link', { name: '查看家长反馈草稿' })).toHaveAttribute('href', '#/feedback');
  });

  it('shows the authoritative student ledger destination after historical completion is saved', () => {
    render(<TurnContent turn={{
      id: 'completion-confirmation', conversationId: 'conversation-1', kind: 'confirmation', actionId: 'completion-action',
      actionName: 'lessons.backfillComplete', target: { type: 'Student', id: 'student-1' },
      beforeSummary: '剩余 15 次', afterSummary: '补录两次完课，剩余 13 次', parameterSummary: {},
      status: 'consumed', expiresAt: '2099-01-01T00:00:00Z', actionToken: null, error: null,
      createdAt: '2026-09-30T00:00:00Z',
    }} confirmation={{ receipt: '已补录 2 次完课并结算，剩余 13 次。' }} />);
    expect(screen.getByText('已补录 2 次完课并结算，剩余 13 次。')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '查看学生账本' })).toHaveAttribute('href', '#/students/student-1');
  });
  it('shows one actionable zero-deduction group confirmation and its saved readback', () => {
    const turn = {
      id: 'member-confirmation', conversationId: 'conversation-1', kind: 'confirmation' as const,
      actionId: 'member-action', actionName: 'lessons.backfillMemberZero',
      target: { type: 'Student' as const, id: 'member-zero-private-target' },
      beforeSummary: '原学生剩余 13，新学生尚未建档',
      afterSummary: '合成乙建档并补录三次出勤，每节扣课 0 次；原学生剩余 13 不变',
      parameterSummary: {}, status: 'pending' as const, expiresAt: '2099-01-01T00:00:00Z',
      actionToken: 'private-token', error: null, createdAt: '2026-09-30T00:00:00Z',
    };
    const { rerender } = render(<TurnContent turn={turn} confirmation={{ onConfirm: () => {} }} />);
    expect(screen.getByRole('button', { name: '确认' })).toBeInTheDocument();
    expect(screen.getByText(/每节扣课 0 次/)).toBeInTheDocument();
    rerender(<TurnContent turn={{ ...turn, status: 'consumed', actionToken: null }}
      confirmation={{ receipt: '已建档并记录 3 次出勤；双方账本不变。' }} />);
    expect(screen.getByText('已建档并记录 3 次出勤；双方账本不变。')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '查看学生与出勤' })).toHaveAttribute('href', '#/students');
    expect(document.body.textContent).not.toContain('member-zero-private-target');
  });
  it('lets the teacher confirm a sourced student record and open the saved student', () => {
    const turn = {
      id: 'record-confirmation', conversationId: 'conversation-1', kind: 'confirmation' as const,
      actionId: 'record-action', actionName: 'students.records.capture',
      target: { type: 'Student' as const, id: 'student-record-target' }, beforeSummary: '当前无待确认记录',
      afterSummary: '为学生创建课堂观察记录，保留原话，分享范围待核对', parameterSummary: {},
      status: 'pending' as const, expiresAt: '2099-01-01T00:00:00Z', actionToken: 'private-token',
      error: null, createdAt: '2026-09-30T00:00:00Z',
    };
    const { rerender } = render(<TurnContent turn={turn} />);
    expect(screen.getByRole('button', { name: '确认' })).toBeInTheDocument();
    rerender(<TurnContent turn={{ ...turn, status: 'consumed', actionToken: null }}
      confirmation={{ receipt: '学生教学记录已保存。' }} />);
    expect(screen.getByText('学生教学记录已保存。')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '查看学生记录' })).toHaveAttribute('href', '#/students/student-record-target');
    expect(document.body.textContent).not.toContain('private-token');
  });
  it('does not show the system pending suffix after a text intent is saved and reloaded', () => {
    const summary = intentSummary('memos.create.prepare', { title: '合成提醒', content: '教师原文：尚未保存，请先检查。', studentId: 'synthetic-student' }, '添加备忘', { 'synthetic-student': '合成学生' });
    const turn: ConfirmationTurnDto = {
      id: 'text-intent', conversationId: 'synthetic', kind: 'confirmation', actionId: 'text-intent-action',
      actionName: 'assistant.intent', presentationStyle: 'text', target: { type: 'Memo', id: 'synthetic' },
      beforeSummary: null, afterSummary: summary, parameterSummary: {}, status: 'pending',
      expiresAt: '2099-01-01T00:00:00Z', actionToken: 'private-token', error: null, createdAt: '2026-10-18T00:00:00Z',
    };
    const { rerender } = render(<TurnContent turn={turn} />);
    expect(screen.getByLabelText('操作确认')).toHaveTextContent('尚未保存。请核对后确认；修改内容后需重新确认。');
    expect(screen.getByRole('button', { name: /^确认$/ })).toBeEnabled();
    rerender(<TurnContent turn={{ ...turn, status: 'consumed', actionToken: null }} />);
    const content = screen.getByLabelText('操作确认');
    expect(content).toHaveTextContent('已保存：');
    expect(content).toHaveTextContent('合成提醒');
    expect(content).toHaveTextContent('教师原文：尚未保存，请先检查。');
    expect(content).not.toHaveTextContent('尚未保存。请核对后确认；修改内容后需重新确认。');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(content).not.toHaveTextContent('核对附注（系统定位信息）');
    expect(document.body.textContent).not.toContain('private-token');
  });
  it('keeps material review details and removes the pending instructions after confirmation', () => {
    const original = '原始材料：教师在原件里写了尚未保存。';
    const pending = '尚未保存。请核对后确认；修改内容后需重新确认。';
    const turn: ConfirmationTurnDto = {
      id: 'material-intent', conversationId: 'synthetic', kind: 'confirmation', actionId: 'material-intent-action',
      actionName: 'assistant.intent', target: { type: 'TeacherPreference', id: 'synthetic' },
      beforeSummary: null, afterSummary: `${original}\n归档材料候选记录\n${pending}`, parameterSummary: {}, status: 'pending',
      expiresAt: '2099-01-01T00:00:00Z', actionToken: 'synthetic-action-token', error: null, createdAt: '2026-12-07T00:00:00Z',
    };
    const { rerender } = render(<TurnContent turn={turn} />);
    expect(screen.getByLabelText('本次执行意图与内容')).toHaveTextContent(pending);
    expect(screen.getByRole('button', { name: '确认并执行' })).toBeEnabled();

    rerender(<TurnContent turn={{ ...turn, status: 'consumed', actionToken: null }} />);
    const details = screen.getByLabelText('本次执行意图与内容');
    expect(details).toHaveTextContent(original);
    expect(details).not.toHaveTextContent(pending);
    expect(screen.getByText('操作已完成')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '确认并执行' })).not.toBeInTheDocument();
  });
  it('shows the memo completion text and its saved destination', () => {
    const turn = {
      id: 'memo-status-confirmation', conversationId: 'conversation-1', kind: 'confirmation' as const,
      actionId: 'memo-status-action', actionName: 'memos.updateStatus',
      target: { type: 'Memo' as const, id: 'memo-private-id' }, beforeSummary: '未完成', afterSummary: '改为已完成',
      parameterSummary: {}, status: 'pending' as const, expiresAt: '2099-01-01T00:00:00Z',
      actionToken: 'private-token', error: null, createdAt: '2026-09-30T00:00:00Z',
    };
    const { rerender } = render(<TurnContent turn={turn} />);
    expect(screen.getByRole('button', { name: '确认' })).toBeInTheDocument();
    rerender(<TurnContent turn={{ ...turn, status: 'consumed', actionToken: null }} confirmation={{ receipt: '备忘状态已更新' }} />);
    expect(screen.getByText('备忘状态已更新')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '查看待办' })).toHaveAttribute('href', '#/today');
    expect(document.body.textContent).not.toContain('memo-private-id');
  });
});
