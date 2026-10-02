import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectedWorkspace } from './ConnectedWorkspace';
import { createDemoData } from '../preview/data';
import { clearPendingPaymentRequests } from './payments/pending-payment';

const mock = vi.hoisted(() => ({
  availability: vi.fn(),
  load: vi.fn(),
  command: vi.fn(),
  schedule: vi.fn(),
  payment: vi.fn(),
  balance: vi.fn(),
  ledger: vi.fn(),
  update: vi.fn(),
  logout: vi.fn(),
  records: vi.fn(),
  timeline: vi.fn(),
  timelineDetail: vi.fn(),
  createFeedback: vi.fn(),
  updateFeedback: vi.fn(),
  feedbackSnapshot: vi.fn(),
  createDraftTask: vi.fn(),
  listDraftTasks: vi.fn(),
  getDraftTask: vi.fn(),
  retryDraftTask: vi.fn(),
  updateDraftTask: vi.fn(),
  prepareCorrection: vi.fn(),
  confirmCorrection: vi.fn(),
}));

vi.mock('../app/teacher-context', () => ({
  useAuth: () => ({ teacherId: 'teacher-a', displayName: '验收老师', email: 'a@example.test', logout: mock.logout }),
}));
vi.mock('./workspace-api', () => ({ loadWorkspace: mock.load, workspaceCommand: mock.command, schedulingCommand: mock.schedule }));
vi.mock('../api/payments', () => ({ createPayment: mock.payment, listLessonLedgerEntries: mock.ledger }));
vi.mock('../api/lesson-status-corrections', () => ({ prepareLessonStatusCorrection: mock.prepareCorrection, confirmLessonStatusCorrection: mock.confirmCorrection }));
vi.mock('../api/students', () => ({
  updateStudentProfile: mock.update,
  getStudentBalance: mock.balance,
  listStudentRecords: mock.records,
  getStudentTimeline: mock.timeline,
  getStudentTimelineDetail: mock.timelineDetail,
  reviewStudentRecord: vi.fn(),
  getStudentRecordSource: vi.fn(),
}));
vi.mock('../api/feedback', () => ({
  createFeedback: mock.createFeedback,
  getFeedbackSnapshot: mock.feedbackSnapshot,
  updateFeedbackContent: mock.updateFeedback,
  createFeedbackDraftTask: mock.createDraftTask,
  listFeedbackDraftTasks: mock.listDraftTasks,
  getFeedbackDraftTask: mock.getDraftTask,
  retryFeedbackDraftTask: mock.retryDraftTask,
  updateFeedbackDraftTask: mock.updateDraftTask,
}));
vi.mock('../api/teaching-tasks', () => ({ getTeachingRuntimeAvailability: mock.availability }));
vi.mock('../connected/assistant', () => ({
  AssistantWorkspace: ({ teacherId }: { teacherId: string }) => <section aria-label="正式教学助手入口"><h1>教学助手</h1><p>当前账号：{teacherId}</p></section>,
}));

function workspaceSnapshot() {
  return {
    data: createDemoData(),
    studentVersions: { s1: 'v1', s2: 'v2' },
    feedbackVersions: {},
    memoVersions: { m1: 'm1-v1' },
    preferenceVersion: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  clearPendingPaymentRequests('teacher-a');
  location.hash = '#/schedules';
  mock.availability.mockResolvedValue({ runtimeAvailability: 'unavailable' });
  mock.load.mockResolvedValue(workspaceSnapshot());
  mock.command.mockResolvedValue({});
  mock.schedule.mockResolvedValue({});
  mock.balance.mockResolvedValue({ purchased: 8, attended: 1, adjustments: 2, remaining: 9 });
  mock.ledger.mockResolvedValue([]);
  mock.records.mockResolvedValue({ items: [] });
  mock.timeline.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 50, hasMore: false });
  mock.listDraftTasks.mockResolvedValue({ items: [] });
});

describe('connected teacher lesson completion', () => {
  it('requires per-student attendance, an explicit deduction, and the preview balance before saving', async () => {
    const state = workspaceSnapshot();
    const planned = state.data.schedules.find((item) => item.id === 'sc2')!;
    planned.version = '2026-10-02T09:00:00.000Z';
    planned.updatedAt = planned.version;
    mock.load.mockResolvedValue(state);

    render(<ConnectedWorkspace />);
    await screen.findByRole('heading', { name: '日程安排' });
    fireEvent.click(screen.getByRole('button', { name: /查看 14:00 至 15:30 小班 · 2 人.*排期详情/ }));
    fireEvent.click(screen.getByRole('button', { name: '核对出勤与课时' }));
    await screen.findByRole('heading', { name: '核对出勤与课时' });
    expect(screen.getByRole('button', { name: '确认完课并保存' })).toBeDisabled();

    fireEvent.click(screen.getAllByRole('radio', { name: '缺勤' })[0]);
    fireEvent.click(screen.getAllByRole('radio', { name: '出勤' })[1]);
    fireEvent.change(screen.getByRole('spinbutton', { name: '张思远本次扣课次数' }), { target: { value: '2' } });
    expect(screen.getByText(/当前余额 9 次 → 拟扣 2 次 → 确认后 7 次/)).toBeInTheDocument();

    mock.balance.mockImplementation(async (_teacherId: string, studentId: string) => {
      const studentCalls = mock.balance.mock.calls.filter(([, calledStudentId]) => calledStudentId === studentId).length;
      const charged = studentId === 's3' && studentCalls > 1;
      return { purchased: 8, attended: charged ? 3 : 1, adjustments: 2, remaining: charged ? 7 : 9 };
    });
    fireEvent.click(screen.getByRole('button', { name: '确认完课并保存' }));
    await screen.findByText('完课已保存，当前余额已重新读取。核对上方余额后可关闭。');

    expect(mock.schedule).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'complete',
      expectedUpdatedAt: expect.any(String),
      attendance: [
        { studentId: 's2', status: 'absent', deductionUnits: 0, expectedBalance: 9 },
        { studentId: 's3', status: 'attended', deductionUnits: 2, expectedBalance: 9 },
      ],
    }));
  });
});
