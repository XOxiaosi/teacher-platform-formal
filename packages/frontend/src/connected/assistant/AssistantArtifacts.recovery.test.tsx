import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { AssistantArtifacts } from './AssistantArtifacts';
import type { AgentTurnDto } from '../../api/conversations';

const get = vi.hoisted(() => vi.fn());
vi.mock('../teaching-content/api', () => ({ contentApi: { get } }));

beforeEach(() => { get.mockReset(); });

it('shows the recycled state while retaining copy of the saved historical version', async () => {
  get.mockImplementation((_id: string, version?: number) => Promise.resolve({ deletedAt: '2026-12-09T00:00:00Z', payload: { title: '报告', markdown: version ? '历史正文' : '当前正文' } }));
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  const turn = { id: 'saved', kind: 'tool', status: 'success', artifact: { kind: 'document', id: 'report', title: '报告', version: 2, hasPresentation: true } } as AgentTurnDto;
  render(<AssistantArtifacts teacherId="teacher-a" turns={[turn]} />);
  expect(await screen.findByText('已移入回收站，可查看和复制历史版本；恢复后可下载。')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'PPT' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '复制' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('历史正文'));
  expect(get).toHaveBeenCalledWith('report', 2);
});
