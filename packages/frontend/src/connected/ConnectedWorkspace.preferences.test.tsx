import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectedWorkspace } from './ConnectedWorkspace';
import { createDemoData } from '../preview/data';

// Exercises the real settings composition and preference HTTP client together.
const mocks = vi.hoisted(() => ({ load: vi.fn(), availability: vi.fn() }));
vi.mock('../app/teacher-context', () => ({ useAuth: () => ({
  teacherId: 'settings-teacher', displayName: '设置核验老师', email: 'settings@example.test', logout: vi.fn(),
}) }));
vi.mock('./workspace-api', () => ({ loadWorkspace: mocks.load, workspaceCommand: vi.fn(), schedulingCommand: vi.fn() }));
vi.mock('../api/teaching-tasks', () => ({ getTeachingRuntimeAvailability: mocks.availability }));
vi.mock('../api/support-feedback', () => ({ listSupportFeedback: vi.fn(async () => ({ items: [], total: 0 })), submitSupportFeedback: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
  location.hash = '#/settings/studio';
  mocks.load.mockResolvedValue({ data: createDemoData(), studentVersions: {}, feedbackVersions: {}, memoVersions: {}, preferenceVersion: null });
  mocks.availability.mockResolvedValue({ runtimeAvailability: 'unavailable' });
});
afterEach(() => vi.unstubAllGlobals());

describe('connected teaching preference destination', () => {
  it('loads, explicitly saves and rereads preferences through the formal settings route', async () => {
    let saved = { background: '初中数学', expression: '先讲具体进步', revision: 7 };
    const requests: RequestInit[] = [];
    const fetch = vi.fn(async (url: string, options: RequestInit) => {
      if (url !== '/api/v1/teaching-preferences') throw new Error(`Unexpected request: ${url}`);
      requests.push(options);
      if (options.method === 'PUT') {
        const input = JSON.parse(String(options.body)) as typeof saved & { expectedRevision: number };
        expect(input.expectedRevision).toBe(saved.revision);
        saved = { background: input.background, expression: input.expression, revision: saved.revision + 1 };
      }
      return new Response(JSON.stringify({ ok: true, data: saved }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetch);

    const workspace = render(<ConnectedWorkspace />);
    await screen.findByDisplayValue('初中数学');
    expect(screen.getByRole('heading', { name: '教学偏好' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '保存演示偏好' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存教学偏好' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('教学背景'), { target: { value: '高中数学' } });
    expect(requests.filter(request => request.method === 'PUT')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: '保存教学偏好' }));
    await screen.findByText('教学偏好已保存，将用于之后的助手请求。');
    expect(requests.filter(request => request.method === 'PUT')).toHaveLength(1);
    expect(JSON.parse(String(requests.find(request => request.method === 'PUT')!.body))).toEqual({
      background: '高中数学', expression: '先讲具体进步', expectedRevision: 7,
    });
    expect(requests.every(request => request.credentials === 'include')).toBe(true);

    workspace.unmount();
    render(<ConnectedWorkspace />);
    await screen.findByDisplayValue('高中数学');
    await waitFor(() => expect(requests.filter(request => request.method === 'GET')).toHaveLength(2));
    expect(screen.getByRole('button', { name: '保存教学偏好' })).toBeDisabled();
  });

  it('mounts the formal desktop settings component through the settings slot', async () => {
    location.hash = '#/settings/desktop';
    render(<ConnectedWorkspace />);
    expect(await screen.findByRole('heading', { name: '设备与应用' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '在设备上打开工作室' })).toBeInTheDocument();
  });
});
