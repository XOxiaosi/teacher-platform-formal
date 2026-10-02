import { describe, expect, it, vi } from 'vitest';
import { err, internalError, ok } from '@teacher-platform/contracts';
import { createWechatSessionRuntime } from '../../../src/features/wechat/wechat-session-runtime.js';
import { parseWechatIlinkEnv } from '../../../src/features/wechat/config.js';
import type { WechatSessionRepository } from '../../../src/features/wechat/wechat-session-repository.js';
import type { IlinkSession } from '../../../src/features/wechat/ilink-login-provider.js';
import { createRunInTeacherContext } from '../../../src/app/composition/wechat-assembly.js';
const session: IlinkSession = { botToken: 'synthetic-only', botId: 'bot-1', externalUserId: 'wx-1', baseUrl: 'https://ilinkai.weixin.qq.com' };
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
function fixture() {
  const repository: WechatSessionRepository = { save: vi.fn(async () => ok(undefined)), remove: vi.fn(async () => ok(undefined)),
    hasBinding: vi.fn(async () => true), getBindingId: vi.fn(async () => 'binding-a'), list: vi.fn(async () => [{ teacherId: 'teacher-a', session }]) };
  const start = vi.fn(async () => ok(undefined)); const stop = vi.fn(async () => ok(undefined));
  const send = vi.fn(async () => ok({ messageId: 'synthetic' }));
  const runtime = createWechatSessionRuntime({ config: parseWechatIlinkEnv({}), repository,
    createSession: () => ({ driver: { start, stop, getStatus: async () => ok('connected') }, adapter: { send } }) });
  return { runtime, repository, start, stop, send };
}
describe('restored WeChat session lifecycle', () => {
  it.each([true, false])('checks active teacher before entering a confirmation or acquiring the teacher database (pool=%s)', async pooled => {
    const pool = { acquire: vi.fn(), release: vi.fn() }; const work = vi.fn();
    const sharedDb = { teacherRegistry: { findFirst: vi.fn(async () => null) } };
    const run = createRunInTeacherContext(pooled ? pool as never : undefined, sharedDb as never);
    await expect(run('disabled-teacher', work)).rejects.toThrow('教师账号当前不可用');
    expect(pool.acquire).not.toHaveBeenCalled(); expect(work).not.toHaveBeenCalled();
  });
  it('does not resurrect a deleted binding from an in-flight startup snapshot', async () => {
    const f = fixture(); const pending = deferred<Array<{ teacherId: string; session: IlinkSession }>>();
    f.repository.list = () => pending.promise;
    const starting = f.runtime.start(async () => undefined);
    await f.runtime.deactivate('teacher-a');
    pending.resolve([{ teacherId: 'teacher-a', session }]); await starting;
    expect(f.start).not.toHaveBeenCalled();
    expect((await f.runtime.adapter.send({ to: 'wx-1', content: 'hello' })).ok).toBe(false);
    expect(f.send).not.toHaveBeenCalled();
  });
  it('isolates a failed restored account and stops the succeeding account on shutdown', async () => {
    const f = fixture(); f.repository.list = async () => [{ teacherId: 'teacher-a', session }, { teacherId: 'teacher-b', session: { ...session, externalUserId: 'wx-2' } }];
    f.start.mockResolvedValueOnce(err(internalError('failed')) as never);
    await f.runtime.start(async () => undefined);
    expect(f.start).toHaveBeenCalledTimes(2);
    expect(await f.runtime.status('teacher-a')).toBeNull(); expect(await f.runtime.status('teacher-b')).toBe('connected');
    await f.runtime.stop(); expect(f.stop).toHaveBeenCalledTimes(1);
  });
  it('does not resume a restored driver after shutdown interrupts the database read', async () => {
    const f = fixture(); const pending = deferred<Array<{ teacherId: string; session: IlinkSession }>>(); f.repository.list = () => pending.promise;
    const starting = f.runtime.start(async () => undefined); await f.runtime.stop();
    pending.resolve([{ teacherId: 'teacher-a', session }]); await starting; expect(f.start).not.toHaveBeenCalled();
  });
});
