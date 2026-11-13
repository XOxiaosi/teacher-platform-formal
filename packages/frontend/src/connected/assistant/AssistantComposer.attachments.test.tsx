import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AssistantComposer } from './AssistantComposer';
import { MaterialUpload } from '../captures/MaterialUpload';

const api = vi.hoisted(() => ({ upload: vi.fn(), capture: vi.fn(), conversation: vi.fn() }));
vi.mock('../../api/materials', () => ({ uploadMaterial: api.upload, createMaterialCapture: api.capture }));
vi.mock('../../api/teaching-tasks', () => ({ createTeachingConversation: api.conversation }));
beforeEach(() => {
  sessionStorage.clear(); vi.resetAllMocks();
  api.upload.mockResolvedValue({ id: 'asset-1', mediaType: 'image' });
  api.capture.mockResolvedValue({ capture: { id: 'capture-1' } });
});
function setup() {
  const send = vi.fn();
  render(<AssistantComposer teacherId="teacher-a" draftScope="conversation-a" available onSend={send}
    attachments={<MaterialUpload compact inAssistant teacherId="teacher-a" conversationId="conversation-a" />} />);
  fireEvent.change(screen.getByLabelText('交给教学助手的工作'), { target: { value: '尚未发送的教学安排' } });
  const trigger = screen.getByRole('button', { name: '图片与语音' }); trigger.focus();
  fireEvent.click(trigger);
  return { send, trigger };
}
describe('composer attachment integration', () => {
  it('opens Excel import from the plus menu without sending the draft', async () => {
    const onExcelOpen = vi.fn(); const send = vi.fn();
    render(<AssistantComposer teacherId="teacher-a" draftScope="conversation-a" available onSend={send}
      attachments={<MaterialUpload compact inAssistant teacherId="teacher-a" conversationId="conversation-a" onExcelOpen={onExcelOpen} />} />);
    fireEvent.change(screen.getByLabelText('交给教学助手的工作'), { target: { value: '保留草稿' } });
    fireEvent.click(screen.getByRole('button', { name: '上传图片、语音或 Excel' }));
    fireEvent.click(screen.getByRole('button', { name: '上传 Excel 表格' }));
    await waitFor(() => expect(onExcelOpen).toHaveBeenCalledTimes(1));
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByLabelText('交给教学助手的工作')).toHaveValue('保留草稿');
  });
  it('opens an accessible dialog from the composer and returns focus without sending its draft', async () => {
    const { send, trigger } = setup();
    const dialog = screen.getByRole('dialog', { name: '上传图片或语音' });
    expect(trigger.closest('.assistant-composer-footer')).not.toBeNull();
    expect(dialog.closest('form')).toBeNull();
    expect(within(dialog).getByRole('button', { name: '关闭' })).toHaveFocus();
    fireEvent.change(within(dialog).getByLabelText('补充说明（可选）'), { target: { value: '独立说明' } });
    fireEvent.keyDown(within(dialog).getByLabelText('补充说明（可选）'), { key: 'Enter' });
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(trigger).toHaveFocus(); expect(send).not.toHaveBeenCalled();
    expect(screen.getByLabelText('交给教学助手的工作')).toHaveValue('尚未发送的教学安排');
  });
  it('submits the attachment in the current conversation without submitting the outer chat form', async () => {
    const { send } = setup();
    const file = new File(['image'], '课堂.png');
    Object.defineProperty(file, 'slice', { value: () => ({ arrayBuffer: async () => new ArrayBuffer(8) }) });
    fireEvent.change(screen.getByLabelText('选择图片或音频'), { target: { files: [file] } });
    await screen.findByText('课堂.png · 待提交');
    fireEvent.click(screen.getByRole('button', { name: '提交材料' }));
    await screen.findByText(/图片材料已保存/);
    expect(api.capture).toHaveBeenCalledWith(expect.objectContaining({ assetIds: ['asset-1'], conversationId: 'conversation-a' }));
    expect(api.conversation).not.toHaveBeenCalled(); expect(send).not.toHaveBeenCalled();
  });
});
