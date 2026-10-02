import { randomBytes, scryptSync } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { createApp } from '../../src/index.js';
import { createDatabaseRouter } from '../../src/app/middleware/database-router.js';
import { createDatabaseClientPool } from '../../src/shared/database-pool/index.js';
import { databaseNameFromUrl, loadDatabaseUrl } from '../../../ops/lib/pg-utils.mjs';

/**
 * Bounded first-cohort application check. It exercises 150 independent login identities
 * against an isolated synthetic database, with at most 10 teacher journeys in flight.
 * All identities deliberately share this one test database; this is not a measurement
 * of 150 separate PostgreSQL databases, provider usage, WeChat traffic, or production.
 */
const TEACHER_COUNT = 150;
const MAX_IN_FLIGHT_TEACHERS = 10;
const REQUEST_TIMEOUT_MS = 15_000;
const PASSWORD = 'synthetic-capacity-password';
const ID_PREFIX = `a04_capacity_${randomBytes(6).toString('hex')}`;
const NOTE_PREFIX = `A04 synthetic capacity ${ID_PREFIX}`;
const prisma = new PrismaClient();
const baseUrl = new URL(loadDatabaseUrl());
const testDatabaseName = databaseNameFromUrl(baseUrl);
const teacherIds = Array.from({ length: TEACHER_COUNT }, (_, index) => `${ID_PREFIX}_${index}`);
const emails = teacherIds.map((_, index) => `${ID_PREFIX}_${index}@example.test`);
const salt = randomBytes(16);
const passwordHash = `scrypt$${salt.toString('base64url')}$${scryptSync(PASSWORD, salt, 64).toString('base64url')}`;
const metrics = new Map<string, number[]>();
const statuses = new Map<string, Map<number, number>>();

let pool: ReturnType<typeof createDatabaseClientPool> | undefined;
let server: Server | undefined;
let appOrigin: string;

interface ResponseData {
  status: number;
  body: Record<string, unknown>;
  cookie?: string;
}

function recordStatus(operation: string, status: number): void {
  const operationStatuses = statuses.get(operation) ?? new Map<number, number>();
  operationStatuses.set(status, (operationStatuses.get(status) ?? 0) + 1);
  statuses.set(operation, operationStatuses);
}

async function jsonRequest(
  operation: string,
  path: string,
  init: RequestInit = {},
): Promise<ResponseData> {
  const startedAt = performance.now();
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  const response = await fetch(new URL(path, appOrigin), {
    ...init,
    headers,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const elapsed = performance.now() - startedAt;
  const samples = metrics.get(operation) ?? [];
  samples.push(elapsed);
  metrics.set(operation, samples);
  recordStatus(operation, response.status);
  const body = await response.json() as Record<string, unknown>;
  const setCookie = response.headers.get('set-cookie');
  const cookie = setCookie?.split(';', 1)[0];
  return { status: response.status, body, ...(cookie ? { cookie } : {}) };
}

async function mapWithLimit<T, R>(items: T[], limit: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index]!, index);
    }
  }));
  return results;
}

function percentile(values: number[], percent: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  return Number(sorted[Math.min(sorted.length - 1, Math.ceil(percent * sorted.length) - 1)]!.toFixed(2));
}

async function resourceSnapshot() {
  const [connectionRows, sizeRows] = await Promise.all([
    prisma.$queryRaw<Array<{ connections: number }>>`
      SELECT COUNT(*)::int AS connections
      FROM pg_stat_activity
      WHERE datname = current_database()
    `,
    prisma.$queryRaw<Array<{ sizeBytes: bigint }>>`
      SELECT pg_database_size(current_database()) AS "sizeBytes"
    `,
  ]);
  return {
    rssBytes: process.memoryUsage().rss,
    databaseConnections: connectionRows[0]?.connections ?? 0,
    databaseSizeBytes: Number(sizeRows[0]?.sizeBytes ?? 0n),
    pooledTenantClients: pool?.size() ?? 0,
  };
}

function requireCookie(response: ResponseData, teacherIndex: number): string {
  expect(response.status, `teacher ${teacherIndex} login status`).toBe(200);
  expect(response.body).toMatchObject({ ok: true });
  expect(response.cookie).toMatch(/^sessionToken=/);
  return response.cookie!;
}

beforeAll(async () => {
  await prisma.teacherRegistry.createMany({
    data: teacherIds.map((id, index) => ({
      id,
      email: emails[index]!,
      passwordHash,
      displayName: `容量合成教师 ${index + 1}`,
      databaseName: testDatabaseName,
    })),
  });

  pool = createDatabaseClientPool({
    baseUrl,
    maxClients: 1,
    registerProcessHooks: false,
  });
  const dbRouter = createDatabaseRouter({ registryPrisma: prisma, pool });
  const app = createApp(prisma, {
    rawPrisma: prisma,
    dbRouter,
    dbPool: pool,
    localSafeMode: true,
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server!.once('listening', resolve);
    server!.once('error', reject);
  });
  const address = server.address() as AddressInfo;
  appOrigin = `http://127.0.0.1:${address.port}`;
}, 30_000);

afterAll(async () => {
  if (server?.listening) {
    await new Promise<void>((resolve, reject) => {
      server!.close((error) => error ? reject(error) : resolve());
    });
  }
  await pool?.closeAll();
  await prisma.webMutationReceipt.deleteMany({ where: { teacherId: { in: teacherIds } } });
  await prisma.memo.deleteMany({ where: { teacherId: { in: teacherIds } } });
  await prisma.sessionStore.deleteMany({ where: { teacherId: { in: teacherIds } } });
  await prisma.teacherRegistry.deleteMany({ where: { id: { in: teacherIds } } });
  await prisma.$disconnect();
}, 30_000);

describe('F20 first cohort: bounded 150-teacher synthetic application check', () => {
  it('logs in 150 identities, reads workspaces, saves synthetic notes, and preserves tenant boundaries', async () => {
    const startResources = await resourceSnapshot();
    const cpuStart = process.cpuUsage();
    const startedAt = performance.now();
    const badLogin = await jsonRequest('login-invalid', '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: emails[0], password: 'wrong synthetic password' }),
    });
    expect(badLogin.status).toBe(401);
    expect(badLogin.cookie).toBeUndefined();

    const cookies = await mapWithLimit(emails, MAX_IN_FLIGHT_TEACHERS, async (email, index) => {
      const login = await jsonRequest('login', '/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password: PASSWORD }),
      });
      return requireCookie(login, index);
    });

    await mapWithLimit(cookies, MAX_IN_FLIGHT_TEACHERS, async (cookie, index) => {
      const marker = `${NOTE_PREFIX} ${index}`;
      const before = await jsonRequest('workspace-read-before', '/api/v1/workspace-web/state', {
        headers: { cookie },
      });
      expect(before.status, `teacher ${index} workspace read`).toBe(200);
      expect(before.body).toMatchObject({ ok: true });
      const beforeData = before.body.data as { memos: Array<{ title: string }> };
      expect(beforeData.memos.some((memo) => memo.title.startsWith(NOTE_PREFIX))).toBe(false);

      const saved = await jsonRequest('memo-save', '/api/v1/workspace-web/memos', {
        method: 'POST',
        headers: { cookie },
        body: JSON.stringify({ clientRequestId: `${ID_PREFIX}_memo_${index}`, text: marker }),
      });
      expect(saved.status, `teacher ${index} synthetic note save`).toBe(200);
      expect(saved.body).toMatchObject({ ok: true });

      const after = await jsonRequest('workspace-read-after', '/api/v1/workspace-web/state', {
        headers: { cookie },
      });
      expect(after.status, `teacher ${index} workspace reread`).toBe(200);
      const afterData = after.body.data as { memos: Array<{ title: string }> };
      const cohortNotes = afterData.memos.filter((memo) => memo.title.startsWith(NOTE_PREFIX));
      expect(cohortNotes).toHaveLength(1);
      expect(cohortNotes[0]!.title).toBe(marker);

      if (index % 10 === 0) {
        const invalid = await jsonRequest('memo-save-invalid', '/api/v1/workspace-web/memos', {
          method: 'POST',
          headers: { cookie },
          body: JSON.stringify({ clientRequestId: `${ID_PREFIX}_invalid_${index}`, text: '' }),
        });
        expect(invalid.status, `teacher ${index} rejected invalid save`).toBe(400);
        expect(invalid.body).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
      }
    });

    // A session cannot switch to another teacher by forging the legacy header.
    const spoofed = await jsonRequest('workspace-read-spoofed-identity', '/api/v1/workspace-web/state', {
      headers: { cookie: cookies[0]!, 'x-teacher-id': teacherIds[1]! },
    });
    expect(spoofed.status).toBe(200);
    const spoofedData = spoofed.body.data as { memos: Array<{ title: string }> };
    const spoofedNotes = spoofedData.memos.filter((memo) => memo.title.startsWith(NOTE_PREFIX));
    expect(spoofedNotes.map((memo) => memo.title)).toEqual([`${NOTE_PREFIX} 0`]);

    const elapsedMs = performance.now() - startedAt;
    const cpu = process.cpuUsage(cpuStart);
    const endResources = await resourceSnapshot();
    const latency = Object.fromEntries([...metrics.entries()].map(([operation, values]) => [operation, {
      count: values.length,
      p50Ms: percentile(values, 0.50),
      p95Ms: percentile(values, 0.95),
      p99Ms: percentile(values, 0.99),
      maxMs: Number(Math.max(...values).toFixed(2)),
    }]));
    const statusCounts = Object.fromEntries([...statuses.entries()].map(([operation, values]) => [
      operation,
      Object.fromEntries(values.entries()),
    ]));
    process.stdout.write(`A04_FIRST_COHORT_CAPACITY_EVIDENCE ${JSON.stringify({
      scope: 'isolated synthetic PostgreSQL; 150 independent teacher identities; shared test database; no model or WeChat calls',
      maxInFlightTeacherJourneys: MAX_IN_FLIGHT_TEACHERS,
      elapsedMs: Number(elapsedMs.toFixed(2)),
      cpuMs: { user: Math.round(cpu.user / 1000), system: Math.round(cpu.system / 1000) },
      resources: {
        rssStartBytes: startResources.rssBytes,
        rssEndBytes: endResources.rssBytes,
        databaseConnectionsStart: startResources.databaseConnections,
        databaseConnectionsEnd: endResources.databaseConnections,
        databaseSizeStartBytes: startResources.databaseSizeBytes,
        databaseSizeEndBytes: endResources.databaseSizeBytes,
        tenantPoolEntries: endResources.pooledTenantClients,
      },
      latency,
      statuses: statusCounts,
      limits: {
        databasePoolMaxClients: 1,
        note: 'All synthetic identities route to the same isolated database; independent tenant database pool capacity was not exercised.',
      },
    })}\n`);
  }, 180_000);
});
