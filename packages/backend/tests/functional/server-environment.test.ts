import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { resolveDatabaseUrl, resolveTrustedProxyCidrs } from '../../src/app/composition/server-environment.js';

function proxyProbe(peer: string, cidrs?: string) {
  const app = express();
  app.set('trust proxy', resolveTrustedProxyCidrs({ TRUSTED_PROXY_CIDRS: cidrs }));
  app.use((req, _res, next) => {
    // Only the transport peer is synthetic; Express parses the forwarded chain.
    Object.defineProperty(req.socket, 'remoteAddress', { value: peer, configurable: true });
    next();
  });
  app.get('/', (req, res) => res.json({ ip: req.ip, ips: req.ips, protocol: req.protocol, secure: req.secure, hostname: req.hostname }));
  return request(app).get('/').set('Host', 'backend.internal')
    .set('X-Forwarded-For', '198.51.100.99, 203.0.113.25')
    .set('X-Forwarded-Proto', 'https').set('X-Forwarded-Host', 'teacher.example');
}

describe('server infrastructure environment', () => {
  it('keeps the local proxy default and only explicitly replaces it', () => {
    expect(resolveTrustedProxyCidrs({})).toBe('loopback');
    expect(resolveTrustedProxyCidrs({ TRUSTED_PROXY_CIDRS: ' 172.30.18.3/32,fd00:18::3/128,172.30.18.3/32 ' }))
      .toEqual(['172.30.18.3/32', 'fd00:18::3/128']);
  });

  it.each(['', ' ', 'true', 'false', '1', '*', 'loopback', 'uniquelocal', 'web', '172.30.18.3',
    '0.0.0.0/0', '::/0', '172.30.18.3/33', 'fd00::/129', '172.30.18.3/-1', '172.30.18.3/032',
    '172.30.18.3/32,', '172.30.18.3/32,,127.0.0.1/32', '999.30.18.3/32', '172.030.18.3/32',
    'fd00::3%eth0/128', '::ffff:172.30.18.3/128', '::ffff:0:0/96', '172.30.18.3/32;true'])
    ('rejects an ambiguous or unsafe proxy setting: %s', value => {
      expect(() => resolveTrustedProxyCidrs({ TRUSTED_PROXY_CIDRS: value })).toThrow('TRUSTED_PROXY_CIDRS');
    });

  it('does not permit an unbounded list of trusted ranges', () => {
    expect(() => resolveTrustedProxyCidrs({ TRUSTED_PROXY_CIDRS: Array(33).fill('172.30.18.3/32').join(',') })).toThrow();
  });

  it.each(['172.30.18.3', '::ffff:172.30.18.3'])('uses the actual client and HTTPS through the exact configured proxy: %s', async peer => {
    const response = await proxyProbe(peer, '172.30.18.3/32');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ip: '203.0.113.25', ips: ['203.0.113.25'], protocol: 'https', secure: true, hostname: 'teacher.example' });
  });

  it.each(['172.30.18.4', '203.0.113.8', '127.0.0.1'])('ignores forged forwarding headers from another peer: %s', async peer => {
    const response = await proxyProbe(peer, '172.30.18.3/32');
    expect(response.body).toEqual({ ip: peer, ips: [], protocol: 'http', secure: false, hostname: 'backend.internal' });
  });

  it('supports an exact IPv6 proxy without trusting its neighboring container', async () => {
    expect((await proxyProbe('fd00:18::3', 'fd00:18::3/128')).body.ip).toBe('203.0.113.25');
    expect((await proxyProbe('fd00:18::4', 'fd00:18::3/128')).body.protocol).toBe('http');
  });

  it('keeps loopback forwarding compatible when no override is configured', async () => {
    expect((await proxyProbe('::ffff:127.0.0.1')).body.ip).toBe('203.0.113.25');
    expect((await proxyProbe('172.30.18.3')).body.protocol).toBe('http');
  });

  it.each([undefined, '', '  '])('fails closed in production without an explicit database URL: %s', DATABASE_URL => {
    expect(() => resolveDatabaseUrl({ NODE_ENV: 'production', DATABASE_URL })).toThrow('DATABASE_URL is required in production');
  });

  it('preserves explicit database URLs and the non-production fallback', () => {
    const DATABASE_URL = 'postgresql://synthetic:password@postgres:5432/platform';
    expect(resolveDatabaseUrl({ NODE_ENV: 'production', DATABASE_URL })).toBe(DATABASE_URL);
    expect(resolveDatabaseUrl({ NODE_ENV: 'test' })).toBe('postgres://localhost:5432/teacher_platform');
    expect(resolveDatabaseUrl({})).toBe('postgres://localhost:5432/teacher_platform');
  });
});
