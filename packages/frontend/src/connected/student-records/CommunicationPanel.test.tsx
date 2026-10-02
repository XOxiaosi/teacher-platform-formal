import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CommunicationPanel } from './CommunicationPanel';
import { createCommunication, listCommunications, updateCommunicationFollowUp, type CommunicationRecord } from '../../api/communications';
import { loadRecords } from './load-records';
vi.mock('../../api/communications', () => ({ createCommunication: vi.fn(), listCommunications: vi.fn(), updateCommunicationFollowUp: vi.fn() }));
vi.mock('./load-records', () => ({ loadRecords: vi.fn(), messageOf: (error: Error) => error.message }));
const item: CommunicationRecord = { record: { id: 'record-1', teacherId: 'teacher-1', studentId: 'student-1', category: 'parent_communication', summary: '原先沟通事实', sourceRecordId: null, occurredAt: '2026-10-02T10:00:00Z', structuredData: null, confidence: 'high', reviewStatus: 'confirmed', visibility: 'internal_only', importance: 'normal', supersedesId: null, createdAt: '2026-10-02T10:00:00Z', updatedAt: '2026-10-02T10:00:00Z' }, detail: { id: 'detail-1', teacherId: 'teacher-1', studentRecordId: 'record-1', direction: 'two_way', channel: 'wechat', parentType: null, parentConcerns: ['作业订正'], teacherResponses: ['次日核对'], agreements: [], followUps: ['复查作业'], nextContactAtTs: '2026-10-03T10:00:00Z', moderationFlagged: null, moderationReasons: null, createdAtTs: '2026-10-02T10:00:00Z', updatedAtTs: '2026-10-02T10:00:00Z' } };
beforeEach(() => { vi.resetAllMocks(); vi.mocked(listCommunications).mockResolvedValue([item]); vi.mocked(loadRecords).mockResolvedValue([item.record]); vi.mocked(createCommunication).mockResolvedValue(item); vi.mocked(updateCommunicationFollowUp).mockResolvedValue(item.detail); });
const setup = () => render(<CommunicationPanel teacherId="teacher-1" studentId="student-1" />);
describe('communication panel', () => {
  it.each([['rejected', '已否决'], ['superseded', '已被更正']])('does not revive %s follow-ups as pending work', async (status, label) => {
    vi.mocked(listCommunications).mockResolvedValue([{ ...item, record: { ...item.record, reviewStatus: status } }]); setup();
    expect(await screen.findByText(new RegExp(label))).toBeInTheDocument(); expect(screen.getByRole('button', { name: '更新跟进安排' })).toBeDisabled(); expect(screen.getByRole('button', { name: '补记沟通结果' })).toBeDisabled();
    fireEvent.click(screen.getByLabelText('只看未完成跟进')); expect(screen.getByText('暂无未完成跟进')).toBeInTheDocument(); expect(screen.queryByText('原先沟通事实')).not.toBeInTheDocument();
  });
  it('saves an actual Beijing event with a private default, explicit channel and related record', async () => {
    setup(); await screen.findByText('原先沟通事实'); fireEvent.click(screen.getByRole('button', { name: '记录已发生的沟通' }));
    fireEvent.change(screen.getByLabelText('实际沟通内容'), { target: { value: '已经通过电话核对作业' } });
    fireEvent.change(screen.getByLabelText('沟通时间（北京时间）'), { target: { value: '2026-10-02T18:20' } });
    fireEvent.change(screen.getByLabelText('沟通渠道'), { target: { value: 'phone' } });
    await screen.findByRole('option', { name: /原先沟通事实/ }); fireEvent.change(screen.getByLabelText('关联教学记录（可选）'), { target: { value: item.record.id } });
    fireEvent.click(screen.getByRole('button', { name: '保存沟通记录' }));
    await waitFor(() => expect(createCommunication).toHaveBeenCalledWith('teacher-1', 'student-1', expect.objectContaining({ summary: '已经通过电话核对作业', occurredAt: '2026-10-02T10:20:00.000Z', visibility: 'internal_only', channel: 'phone', relatedRecordId: item.record.id, clientRequestId: expect.any(String) })));
    expect(await screen.findByText('沟通记录已保存。')).toBeInTheDocument();
  });
  it('keeps failed inputs and reuses the request id for a retry', async () => {
    vi.mocked(createCommunication).mockRejectedValueOnce(new Error('连接中断，请重试'));
    setup(); await screen.findByText('原先沟通事实'); fireEvent.click(screen.getByRole('button', { name: '补记沟通结果' }));
    fireEvent.change(screen.getByLabelText('实际沟通内容'), { target: { value: '家长已确认' } }); fireEvent.click(screen.getByRole('button', { name: '保存沟通记录' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('连接中断'); const requestId = vi.mocked(createCommunication).mock.calls[0][2].clientRequestId;
    expect(screen.getByLabelText('实际沟通内容')).toHaveValue('家长已确认'); fireEvent.click(screen.getByRole('button', { name: '保存沟通记录' }));
    await waitFor(() => expect(createCommunication).toHaveBeenCalledTimes(2)); expect(vi.mocked(createCommunication).mock.calls[1][2]).toMatchObject({ clientRequestId: requestId, relatedRecordId: item.record.id });
  });
  it('updates only follow-up arrangements with the original version and preserves errors on conflicts', async () => {
    vi.mocked(updateCommunicationFollowUp).mockRejectedValue(new Error('记录已变化，请刷新'));
    setup(); await screen.findByText('原先沟通事实'); fireEvent.click(screen.getByRole('button', { name: '更新跟进安排' }));
    fireEvent.change(screen.getByLabelText('仍需跟进（每行一项）'), { target: { value: '' } }); fireEvent.change(screen.getByLabelText('下次联系时间（北京时间）'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: '保存跟进安排' })); expect(await screen.findByRole('alert')).toHaveTextContent('记录已变化');
    expect(updateCommunicationFollowUp).toHaveBeenCalledWith('teacher-1', 'student-1', 'record-1', { expectedUpdatedAt: item.detail.updatedAtTs, followUps: [], nextContactAt: null });
    expect(screen.getByText('原先沟通事实')).toBeInTheDocument();
  });
  it('does not display a late result from the previous student after switching', async () => {
    let resolve!: (value: CommunicationRecord[]) => void; vi.mocked(listCommunications).mockImplementationOnce(() => new Promise(done => { resolve = done; })).mockResolvedValueOnce([]);
    const view = setup(); view.rerender(<CommunicationPanel teacherId="teacher-1" studentId="student-2" />); await screen.findByText('暂无沟通记录');
    resolve([item]); await waitFor(() => expect(screen.queryByText('原先沟通事实')).not.toBeInTheDocument());
  });
});
