import { err, validationError } from '@teacher-platform/contracts';
import type { Logger } from '../../shared/logger/index.js';
import { createIlinkContextStore, createIlinkLongPollDriver } from './ilink-long-poll-driver.js';
import { createIlinkHttpClient, createIlinkOutboundAdapter } from './ilink-transport.js';
import type { IlinkSession } from './ilink-login-provider.js';
import type { WechatSessionRepository } from './wechat-session-repository.js';
import type { WechatTextAdapter } from './outbound.js';
import type { NormalizedInboundMessage, WechatIlinkConfig, WechatProviderDriver } from './types.js';

/** Each stored teacher binding owns its driver and reply context. No shared
 * platform token is substituted for a teacher whose session is unavailable. */
export function createWechatSessionRuntime(options: { config: WechatIlinkConfig; repository: WechatSessionRepository; logger?: Logger;
  createSession?: (session: IlinkSession) => { driver: WechatProviderDriver; adapter: WechatTextAdapter };
}) {
  const active = new Map<string, { session: IlinkSession; bindingId: string; driver: WechatProviderDriver; adapter: WechatTextAdapter }>();
  const versions = new Map<string, number>();
  let onMessage: ((message: NormalizedInboundMessage) => Promise<void>) | undefined;
  let generation = 0;
  async function deactivate(teacherId: string) {
    versions.set(teacherId, (versions.get(teacherId) ?? 0) + 1);
    const current = active.get(teacherId); active.delete(teacherId);
    await current?.driver.stop();
  }
  async function activate(teacherId: string, session: IlinkSession, expectedVersion?: number) {
    if (expectedVersion !== undefined && (versions.get(teacherId) ?? 0) !== expectedVersion) return;
    const currentVersion = (versions.get(teacherId) ?? 0) + 1; versions.set(teacherId, currentVersion);
    const previous = active.get(teacherId); active.delete(teacherId);
    await previous?.driver.stop();
    if (!onMessage || versions.get(teacherId) !== currentVersion) return;
    const bindingId = await options.repository.getBindingId(teacherId);
    if (!bindingId || !onMessage || versions.get(teacherId) !== currentVersion) return;
    const config = { ...options.config, apiBaseUrl: session.baseUrl, botToken: session.botToken };
    const client = createIlinkHttpClient({ apiBaseUrl: session.baseUrl, botToken: session.botToken, requestTimeoutMs: config.outboundTimeoutMs });
    const contextStore = createIlinkContextStore({ ttlMs: config.contextTokenTtlMs });
    const transport = options.createSession?.(session) ?? {
      driver: createIlinkLongPollDriver({ config, client, contextStore, logger: options.logger }),
      adapter: createIlinkOutboundAdapter({ client, contextStore }),
    };
    const { driver } = transport;
    const entry = { session, bindingId, ...transport };
    active.set(teacherId, entry);
    const result = await driver.start(async raw => {
      const message = raw as NormalizedInboundMessage;
      if (active.get(teacherId) !== entry || message.fromExternalUserId !== session.externalUserId
        || (message.toExternalUserId && message.toExternalUserId !== session.botId)) return;
      if (await options.repository.getBindingId(teacherId) !== bindingId) { await deactivate(teacherId); return; }
      if (active.get(teacherId) !== entry) return;
      await onMessage?.({ ...message, channelIdentityId: bindingId });
    });
    if (!result.ok) { if (active.get(teacherId) === entry) active.delete(teacherId); throw new Error('微信连接启动失败'); }
  }
  const adapter: WechatTextAdapter = { async send(input) {
    const found = [...active.entries()].find(([, item]) => item.session.externalUserId === input.to);
    if (!found) return err(validationError('微信尚未连接，无法回复'));
    const [teacherId, entry] = found;
    if (input.channelIdentityId && input.channelIdentityId !== entry.bindingId) return err(validationError('原微信关联已失效，回复已保留在工作空间'));
    if (await options.repository.getBindingId(teacherId) !== entry.bindingId || active.get(teacherId) !== entry) return err(validationError('微信关联已失效，无法回复'));
    return entry.adapter.send(input);
  } };
  return {
    activate, deactivate, adapter,
    async status(teacherId: string) {
      const current = active.get(teacherId);
      if (!current) return null;
      const result = await current.driver.getStatus();
      return result.ok ? result.value : 'error' as const;
    },
    async start(handler: (message: NormalizedInboundMessage) => Promise<void>) {
      const ownGeneration = ++generation; onMessage = handler;
      const initialVersions = new Map(versions);
      const rows = await options.repository.list();
      for (const row of rows) {
        if (ownGeneration !== generation) return;
        if (active.has(row.teacherId)) continue;
        try {
          if (!await options.repository.hasBinding(row.teacherId)) continue;
          if (ownGeneration !== generation) return;
          await activate(row.teacherId, row.session, initialVersions.get(row.teacherId) ?? 0);
        } catch { options.logger?.error('wechat session could not be restored'); }
      }
    },
    async stop() { generation += 1; onMessage = undefined; await Promise.all([...active.keys()].map(deactivate)); },
  };
}
