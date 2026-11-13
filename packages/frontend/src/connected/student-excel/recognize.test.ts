import { beforeEach, describe, expect, it, vi } from 'vitest';
import { recognizeColumns } from './recognize';
import { createNewTeachingConversation, getTeachingTask, listTeachingTaskEvents, sendTeachingTaskMessage } from '../../api/teaching-tasks';

vi.mock('../../api/teaching-tasks', () => ({ createNewTeachingConversation: vi.fn(), getTeachingTask: vi.fn(), listTeachingTaskEvents: vi.fn(), sendTeachingTaskMessage: vi.fn() }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(createNewTeachingConversation).mockResolvedValue({ id: 'synthetic-conversation' } as never);
  vi.mocked(sendTeachingTaskMessage).mockResolvedValue({ task: { id: 'task', conversationId: 'synthetic-conversation', status: 'succeeded' }, receipt: { executionId: 'execution' } } as never);
});
describe('AI 表头识别', () => {
  it('发送预览并校验对应执行结果', async () => {
    vi.mocked(listTeachingTaskEvents).mockResolvedValue({ items: [{ eventKind: 'assistant_message', executionId: 'other', content: '{"name":1}' }, { eventKind: 'assistant_message', executionId: 'execution', content: '{"headerRow":1,"name":0,"grade":1}' }], nextSeq: null } as never);
    expect(await recognizeColumns('fake-teacher', [['学生名单'], ['姓名', '年级']])).toEqual({ columns: { name: 0, grade: 1 }, headerRow: 1 });
    const message = vi.mocked(sendTeachingTaskMessage).mock.calls[0][1].message;
    expect(message).toContain('姓名'); expect(message).not.toContain('小甲'); expect(getTeachingTask).not.toHaveBeenCalled();
  });
  it('对越界或冲突结果停止导入', async () => {
    vi.mocked(listTeachingTaskEvents).mockResolvedValue({ items: [{ eventKind: 'assistant_message', executionId: 'execution', content: '{"headerRow":0,"name":0,"grade":0}' }], nextSeq: null } as never);
    await expect(recognizeColumns('fake-teacher', [['姓名', '年级']])).rejects.toThrow('冲突');
  });
  it('不会把欠费和剩余课时当作缴费与购买课时', async () => {
    vi.mocked(listTeachingTaskEvents).mockResolvedValue({ items: [{ eventKind: 'assistant_message', executionId: 'execution', content: '{"headerRow":0,"name":0,"paymentAmount":1,"purchasedLessons":2}' }], nextSeq: null } as never);
    await expect(recognizeColumns('fake-teacher', [['姓名', '欠费金额', '剩余课时']])).resolves.toEqual({ headerRow: 0, columns: { name: 0 } });
  });
  it('不会把金额余额当作课时余额', async () => {
    vi.mocked(listTeachingTaskEvents).mockResolvedValue({ items: [{ eventKind: 'assistant_message', executionId: 'execution', content: '{"headerRow":0,"name":0,"balance":1}' }], nextSeq: null } as never);
    await expect(recognizeColumns('fake-teacher', [['姓名', '余额金额（元）']])).resolves.toEqual({ headerRow: 0, columns: { name: 0 } });
  });
});
