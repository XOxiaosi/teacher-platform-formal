import { describe, expect, it, vi } from 'vitest';
const request = vi.hoisted(() => vi.fn());
vi.mock('../api/client', () => ({ apiRequest: request }));
vi.mock('../api/auth', () => ({ me: vi.fn().mockResolvedValue({ id: 'teacher' }) }));
import { loadWorkspace } from './workspace-api';

describe('student directory source fields', () => {
  it('preserves formal status, source, goal and creation date instead of inventing enrollment data', async () => {
    request.mockImplementation(async (path: string) => {
      if (path.startsWith('/students?')) return { items: [{ id: 'student', teacherId: 'teacher', name: '测试学生', grade: '高一', currentStatus: 'paused', source: '转介绍', stageGoal: '函数基础', createdAt: '2026-10-01T00:00:00Z' }], total: 1 };
      if (path.includes('/balance')) return { remaining: -2 };
      if (path.includes('/records')) return { items: [], total: 0 };
      if (path === '/workspace-web/state') return { memos: [], preferences: null, businessDate: '2026-10-29' };
      if (path === '/scheduling-web/state') return { schedules: [], recurrenceRules: [], completionRecords: [] };
      return { items: [], total: 0 };
    });
    const snapshot = await loadWorkspace('teacher');
    expect(snapshot.data.students[0]).toMatchObject({ id: 'student', currentStatus: 'paused', source: '转介绍', stageGoal: '函数基础', createdAt: '2026-10-01T00:00:00Z', balance: -2 });
    expect(snapshot.data.students[0]).not.toHaveProperty('school');
  });
});
