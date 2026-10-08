import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

/** Desktop channel opt-in belongs to this data directory, never the ambient
 * shell. Missing config keeps acceptance/test environments offline. No tokens
 * belong here: confirmed sessions use the existing encrypted account store. */
export function connectedWechat(directory) {
  const path = join(directory, 'wechat-channel.json');
  if (!existsSync(path)) return {};
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || realpathSync(path) !== path || stat.size > 4096) {
    throw new Error('微信连接配置文件不安全，未启动连接。');
  }
  let config;
  try { config = JSON.parse(readFileSync(path, 'utf8')); }
  catch { throw new Error('微信连接配置无法读取，未启动连接。'); }
  if (config?.kind !== 'teacher-platform-wechat/v1' || typeof config.enabled !== 'boolean'
    || Object.keys(config).some(key => !['kind', 'enabled'].includes(key))) {
    throw new Error('微信连接配置无效，未启动连接。');
  }
  return config.enabled ? { WECHAT_ILINK_ENABLED: 'true', LOCAL_SAFE_WECHAT_ENABLED: 'true' } : {};
}
