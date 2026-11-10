import { describe, expect, it, vi } from 'vitest';
import { ok } from '@teacher-platform/contracts';
import { deferredIntentRegistry, type DeferredIntentOptions } from '../../../src/app/teaching-runtime/deferred-intent.js';
import { createToolRegistry } from '../../../src/shared/tool-registry/index.js';

function setup() {
  const transaction = vi.fn(async () => ok({ status: 'pending_confirmation', saved: false }));
  const getClient = vi.fn(async () => ({ $transaction: transaction }));
  const handler = vi.fn();
  const registry = createToolRegistry();
  deferredIntentRegistry(registry, { teacherId: 'teacher-synthetic', getClient } as unknown as DeferredIntentOptions)
    .register({ name: 'students.create.prepare', description: '新增学生', parameters: {}, sideEffect: 'create', confirmation: 'required' }, handler);
  return { getClient, handler, run: (args: unknown, teacherId = 'teacher-synthetic') => registry.execute('students.create.prepare', args, { teacherId }) };
}

describe('student intent validation before creating a confirmation card', () => {
  it.each([undefined, null, '', '   ', 1, '年'.repeat(41)])('rejects invalid grade %j without accessing storage or executing writes', async grade => {
    const s = setup();
    const result = await s.run({ name: '学生甲', ...(grade !== undefined && { grade }) });
    expect(result).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR', field: 'grade', message: expect.stringContaining('请补充学生年级') } });
    if (!result.ok) {
      expect(result.error.message).toContain('当前对话直接回复');
      expect(result.error.message).toContain('姓名：学生甲，年级：高一');
      expect(result.error.message).toContain('新确认卡');
    }
    expect(s.getClient).not.toHaveBeenCalled();
    expect(s.handler).not.toHaveBeenCalled();
  });
  it.each([undefined, '', ' ', '名'.repeat(81)])('rejects invalid name %j before preparing a card', async name => {
    const s = setup();
    expect(await s.run({ ...(name !== undefined && { name }), grade: '高一' })).toMatchObject({ ok: false, error: { field: 'name' } });
    expect(s.getClient).not.toHaveBeenCalled();
  });
  it('does not let clear intent bypass missing required fields', async () => {
    const s = setup();
    expect(await s.run({ name: '学生乙', intentResolution: 'clear' })).toMatchObject({ ok: false, error: { field: 'grade' } });
    expect(s.getClient).not.toHaveBeenCalled();
  });
  it('passes complete fields to the existing confirmation transaction without calling the write handler', async () => {
    const s = setup();
    expect(await s.run({ name: '学生甲', grade: '高一' })).toEqual(ok({ status: 'pending_confirmation', saved: false }));
    expect(s.getClient).toHaveBeenCalledOnce();
    expect(s.handler).not.toHaveBeenCalled();
  });
  it('keeps the teacher ownership check ahead of field validation', async () => {
    const s = setup();
    expect(await s.run({ name: '学生甲' }, 'teacher-other')).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(s.getClient).not.toHaveBeenCalled();
  });
});
