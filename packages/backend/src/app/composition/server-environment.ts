import { isIP, SocketAddress } from 'node:net';

/** Startup-only infrastructure settings stay separate from business assembly. */
export function resolveDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.DATABASE_URL?.trim();
  if (configured) return configured;
  if (env.NODE_ENV === 'production') throw new Error('DATABASE_URL is required in production');
  return 'postgres://localhost:5432/teacher_platform';
}

/** Explicit entries replace loopback: Docker must trust its proxy, not its LAN.
 * Express handles forwarded headers only when the immediate peer is trusted. */
export function resolveTrustedProxyCidrs(env: NodeJS.ProcessEnv = process.env): 'loopback' | string[] {
  if (env.TRUSTED_PROXY_CIDRS === undefined) return 'loopback';
  const entries = env.TRUSTED_PROXY_CIDRS.split(',').map(value => value.trim());
  const invalid = () => new Error('TRUSTED_PROXY_CIDRS must contain explicit IPv4/IPv6 CIDRs with nonzero prefixes; use IPv4 CIDRs for mapped addresses');
  if (entries.length > 32) throw invalid();
  for (const entry of entries) {
    const match = /^([^/\s%]+)\/([1-9]\d{0,2})$/u.exec(entry);
    if (!match) throw invalid();
    const address = match[1]!;
    const version = isIP(address);
    const prefix = Number(match[2]);
    if (!version || prefix > (version === 4 ? 32 : 128)) throw invalid();
    // A mapped /96 means every IPv4 address. Keep one unambiguous address family
    // in configuration; Express still accepts mapped IPv4 socket addresses.
    if (version === 6 && new SocketAddress({ address, family: 'ipv6' }).address.startsWith('::ffff:')) throw invalid();
  }
  return [...new Set(entries)];
}
