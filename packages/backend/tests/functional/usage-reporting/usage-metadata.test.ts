import { describe, expect, it, vi } from 'vitest';
import { createDshBudgetBridge } from '../../../src/app/teaching-runtime/dsh-budget-bridge.js';
import { classifyTeachingFunction, resolveTeachingUsageChannel } from '../../../src/features/usage-reporting/usage-metadata.js';

describe('usage metadata is platform-derived and content-free', () => {
  it('maps admitted tool names to one function domain and marks ambiguous scopes unclassified', () => {
    expect(classifyTeachingFunction(['students.create.prepare', 'students.updateProfile.prepare'])).toBe('students');
    expect(classifyTeachingFunction(['lessons.backfillMemberZero.prepare'])).toBe('scheduling');
    expect(classifyTeachingFunction(['lessons.complete.prepare'])).toBe('scheduling');
    expect(classifyTeachingFunction(['lessons.statusCorrection.prepare'])).toBe('scheduling');
    expect(classifyTeachingFunction(['materials.candidates.edit.prepare'])).toBe('materials');
    expect(classifyTeachingFunction(['teacher.preferences.update.prepare'])).toBe('teacher');
    expect(classifyTeachingFunction(['feedback.draft.create.prepare', 'payments.create.prepare'])).toBe('unclassified');
    expect(classifyTeachingFunction([])).toBe('unclassified');
  });

  it('resolves channel from trusted mappings and fails closed to unclassified if the mapping is ambiguous or unavailable', async () => {
    const noMapping = { channelConversation: { findMany: vi.fn().mockResolvedValue([]) } };
    const wechat = { channelConversation: { findMany: vi.fn().mockResolvedValue([{ channel: 'wechat' }]) } };
    const ambiguous = { channelConversation: { findMany: vi.fn().mockResolvedValue([{ channel: 'wechat' }, { channel: 'other' }]) } };
    const broken = { channelConversation: { findMany: vi.fn().mockRejectedValue(new Error('synthetic unavailable')) } };
    const tooMany = { channelConversation: { findMany: vi.fn().mockResolvedValue([{ channel: 'wechat' }, { channel: 'wechat' }, { channel: 'wechat' }]) } };
    await expect(resolveTeachingUsageChannel(noMapping as never, 'teacher-a', 'conversation-a')).resolves.toBe('web');
    await expect(resolveTeachingUsageChannel(wechat as never, 'teacher-a', 'conversation-a')).resolves.toBe('wechat');
    await expect(resolveTeachingUsageChannel(ambiguous as never, 'teacher-a', 'conversation-a')).resolves.toBe('unclassified');
    await expect(resolveTeachingUsageChannel(tooMany as never, 'teacher-a', 'conversation-a')).resolves.toBe('unclassified');
    await expect(resolveTeachingUsageChannel(broken as never, 'teacher-a', 'conversation-a')).resolves.toBe('unclassified');
  });

  it('passes only trusted task, execution, channel, and function metadata to each budget reservation', async () => {
    const reserve = vi.fn(async () => ({}));
    const settle = vi.fn(async () => ({ state: 'reported' }));
    const policy = { model: 'synthetic-only', version: 3, maxInputTokens: 100, maxOutputTokens: 80 };
    const bridge = createDshBudgetBridge({ service: { policy: vi.fn(), reserve, settle }, teacherId: 'teacher-a',
      sessionId: 'session-a', executionId: 'execution-a', policy, metadata: {
        taskId: 'task-a', executionId: 'execution-a', channel: 'wechat', functionCategory: 'feedback',
      } });
    await bridge.handle({ type: 'budget_reserve', sessionId: 'session-a', executionId: 'execution-a', callId: 1 });
    expect(reserve).toHaveBeenCalledWith({ id: expect.stringMatching(/:1$/), teacherId: 'teacher-a', model: 'synthetic-only',
      settingsVersion: 3, metadata: { taskId: 'task-a', executionId: 'execution-a', channel: 'wechat', functionCategory: 'feedback' } });
    expect(JSON.stringify(reserve.mock.calls[0][0])).not.toContain('teacher message');
  });
});
