import { randomBytes, scryptSync } from 'node:crypto';
import { spawn } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, expect } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { createApp } from '../../src/index.js';
import { createDatabaseRouter } from '../../src/app/middleware/database-router.js';
import {
  createDatabaseClientPool,
  withDatabaseUrl,
} from '../../src/shared/database-pool/index.js';

/**
 * F20 capacity check against 150 physically separate databases. The template and
 * clones exist only in the PostgreSQL 17 cluster owned by run-tests-with-postgres.mjs.
 */
export const TEACHER_COUNT = 150;
export const MAX_IN_FLIGHT_TEACHERS = 10;
export const POOL_MAX_CLIENTS = 16;
const SAME_ID_FIXTURE_TENANTS = 2;
export const POOL_IDLE_TTL_MS = 150;
export const POOL_SWEEP_INTERVAL_MS = 20;
const REQUEST_TIMEOUT_MS = 20_000;
export const PASSWORD = 'synthetic-isolated-db-capacity-password';
export const ID_PREFIX = `f20_isodb_${randomBytes(6).toString('hex')}`;
const DATABASE_PREFIX = ID_PREFIX;
const SHARED_MEMO_ID = `f20_${randomBytes(12).toString('hex')}`;
const SHARED_MEMO_TITLE_PREFIX = `F20 shared-id fixture ${ID_PREFIX}`;
export const NOTE_PREFIX = `F20 tenant write ${ID_PREFIX}`;

function assertSyntheticHarnessEnvironment(): URL {
  const sentinel = process.env.TEACHER_PLATFORM_ISOLATED_TEST_HARNESS;
  if (!/^teacher-platform-pg17:[a-f0-9]{64}$/.test(sentinel ?? '')
    || process.env.TEACHER_PLATFORM_TEST_DATABASE !== '1') {
    throw new Error('SAFETY_BLOCK: isolated database capacity test requires the PostgreSQL 17 test harness');
  }

  const configuredUrl = process.env.DATABASE_URL;
  if (!configuredUrl) throw new Error('SAFETY_BLOCK: isolated harness DATABASE_URL is missing');
  const url = new URL(configuredUrl);
  const activeDatabaseName = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!['postgres:', 'postgresql:'].includes(url.protocol)
    || url.hostname !== '127.0.0.1'
    || !(activeDatabaseName === 'teacher_platform' || /^teacher_platform_test_[a-f0-9]{12}$/.test(activeDatabaseName))
    || ['5432', '55432'].includes(url.port || '5432')
    || decodeURIComponent(url.username) !== 'postgres'
    || url.password) {
    throw new Error('SAFETY_BLOCK: capacity test rejected a non-synthetic PostgreSQL target');
  }
  return url;
}

const baseUrl = assertSyntheticHarnessEnvironment();
const teacherIds = Array.from({ length: TEACHER_COUNT }, (_, index) => `${ID_PREFIX}_teacher_${index}`);
export const emails = teacherIds.map((_, index) => `${ID_PREFIX}_${index}@example.test`);
export const tenantDatabaseNames = Array.from({ length: TEACHER_COUNT }, (_, index) => `${DATABASE_PREFIX}_${String(index).padStart(3, '0')}`);
const salt = randomBytes(16);
const passwordHash = `scrypt$${salt.toString('base64url')}$${scryptSync(PASSWORD, salt, 64).toString('base64url')}`;
const registryPrisma = new PrismaClient();
const pgToolEnvironment: NodeJS.ProcessEnv = {
  ...process.env,
  PGHOST: baseUrl.hostname,
  PGPORT: baseUrl.port || '5432',
  PGUSER: decodeURIComponent(baseUrl.username),
  PGDATABASE: 'postgres',
};
export const diagnosticEpoch = performance.now();

let createdTenantDatabases: string[] = [];
export let pool: ReturnType<typeof createDatabaseClientPool> | undefined;
let server: Server | undefined;
let appOrigin = '';
export const latencySamples = new Map<string, number[]>();
export const statusCounts = new Map<string, Map<number, number>>();
export let maximumPoolEntriesObserved = 0;
export const disconnectObservations = {
  calls: 0,
  completed: 0,
  errors: [] as string[],
  events: [] as Array<{ databaseName: string; event: 'start' | 'complete' | 'error'; atMs: number; durationMs?: number; message?: string }>,
  byDatabase: new Map<string, { calls: number; completed: number; errors: number; durationsMs: number[] }>(),
};

interface JsonResponse {
  status: number;
  body: Record<string, unknown>;
  cookie?: string;
}

export function observePoolSize(): void {
  maximumPoolEntriesObserved = Math.max(maximumPoolEntriesObserved, pool?.size() ?? 0);
}

function createObservedPrismaClient(databaseName: string): PrismaClient {
  const client = new PrismaClient({ datasources: { db: { url: withDatabaseUrl(baseUrl, databaseName) } } });
  const disconnect = client.$disconnect.bind(client);
  client.$disconnect = async () => {
    const startedAt = performance.now();
    disconnectObservations.calls += 1;
    const observation = disconnectObservations.byDatabase.get(databaseName)
      ?? { calls: 0, completed: 0, errors: 0, durationsMs: [] };
    observation.calls += 1;
    disconnectObservations.byDatabase.set(databaseName, observation);
    disconnectObservations.events.push({ databaseName, event: 'start', atMs: Number((startedAt - diagnosticEpoch).toFixed(2)) });
    try {
      await disconnect();
      const durationMs = performance.now() - startedAt;
      disconnectObservations.completed += 1;
      observation.completed += 1;
      observation.durationsMs.push(durationMs);
      disconnectObservations.events.push({
        databaseName,
        event: 'complete',
        atMs: Number((performance.now() - diagnosticEpoch).toFixed(2)),
        durationMs: Number(durationMs.toFixed(2)),
      });
    } catch (error) {
      observation.errors += 1;
      const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      disconnectObservations.errors.push(`${databaseName}: ${message}`);
      disconnectObservations.events.push({
        databaseName,
        event: 'error',
        atMs: Number((performance.now() - diagnosticEpoch).toFixed(2)),
        durationMs: Number((performance.now() - startedAt).toFixed(2)),
        message,
      });
      throw error;
    }
  };
  return client;
}

function createObservedPool() {
  return createDatabaseClientPool({
    baseUrl,
    maxClients: POOL_MAX_CLIENTS,
    idleTtlMs: POOL_IDLE_TTL_MS,
    sweepIntervalMs: POOL_SWEEP_INTERVAL_MS,
    registerProcessHooks: false,
    createClient: createObservedPrismaClient,
  });
}

function recordStatus(operation: string, status: number): void {
  const counts = statusCounts.get(operation) ?? new Map<number, number>();
  counts.set(status, (counts.get(status) ?? 0) + 1);
  statusCounts.set(operation, counts);
}

export async function jsonRequest(operation: string, path: string, init: RequestInit = {}): Promise<JsonResponse> {
  const startedAt = performance.now();
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has('content-type')) headers.set('content-type', 'application/json');
  const response = await fetch(new URL(path, appOrigin), {
    ...init,
    headers,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const elapsed = performance.now() - startedAt;
  const samples = latencySamples.get(operation) ?? [];
  samples.push(elapsed);
  latencySamples.set(operation, samples);
  recordStatus(operation, response.status);
  observePoolSize();
  const body = await response.json() as Record<string, unknown>;
  const cookieHeader = response.headers.get('set-cookie');
  const cookie = cookieHeader?.split(';', 1)[0];
  return { status: response.status, body, ...(cookie ? { cookie } : {}) };
}

export async function mapWithLimit<T, R>(items: T[], limit: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let failed = false;
  let firstError: unknown;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      if (failed) return;
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      try {
        results[index] = await worker(items[index]!, index);
      } catch (error) {
        if (!failed) firstError = error;
        failed = true;
        return;
      }
    }
  }));
  if (failed) throw firstError;
  return results;
}

export function percentile(values: number[], percent: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  return Number(sorted[Math.min(sorted.length - 1, Math.ceil(percent * sorted.length) - 1)]!.toFixed(2));
}

function pgTool(command: 'createdb' | 'dropdb', databaseName: string, template?: string): Promise<void> {
  if (!/^f20_isodb_[a-f0-9]{12}_\d{3}$/.test(databaseName)) {
    return Promise.reject(new Error(`SAFETY_BLOCK: refusing to manage unexpected tenant database name: ${databaseName}`));
  }
  const args = command === 'createdb'
    ? [`--maintenance-db=postgres`, `--template=${template ?? 'teacher_platform'}`, databaseName]
    : ['--if-exists', '--force', databaseName];
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: pgToolEnvironment,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout?.on('data', (chunk: Buffer) => { stdout = `${stdout}${chunk.toString()}`.slice(-4000); });
    child.stderr?.on('data', (chunk: Buffer) => { stderr = `${stderr}${chunk.toString()}`.slice(-4000); });
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, 90_000);
    child.once('error', (error) => {
      clearTimeout(timeout);
      reject(new Error(`${command} ${databaseName} failed to start: ${error.message}`));
    });
    child.once('close', (code) => {
      clearTimeout(timeout);
      if (!timedOut && code === 0) {
        resolve();
        return;
      }
      const details = timedOut ? 'timed out after 90 seconds' : stderr.trim() || stdout.trim() || `exit ${code ?? 'unknown'}`;
      reject(new Error(`${command} ${databaseName} failed: ${details}`));
    });
  });
}

export async function clusterSnapshot() {
  const [serverRows, connectionRows, databaseRows, sizeRows] = await Promise.all([
    registryPrisma.$queryRaw<Array<{ version: string }>>`SELECT current_setting('server_version') AS version`,
    registryPrisma.$queryRaw<Array<{ connections: number }>>`
      WITH refreshed AS MATERIALIZED (SELECT pg_stat_clear_snapshot())
      SELECT COUNT(*)::int AS connections
      FROM pg_stat_activity, refreshed
      WHERE left(datname, length(${DATABASE_PREFIX})) = ${DATABASE_PREFIX}
    `,
    registryPrisma.$queryRaw<Array<{ databases: number }>>`
      SELECT COUNT(*)::int AS databases
      FROM pg_database
      WHERE left(datname, length(${DATABASE_PREFIX})) = ${DATABASE_PREFIX}
    `,
    registryPrisma.$queryRaw<Array<{ sizeBytes: bigint }>>`
      SELECT COALESCE(SUM(pg_database_size(datname)), 0)::bigint AS "sizeBytes"
      FROM pg_database
      WHERE left(datname, length(${DATABASE_PREFIX})) = ${DATABASE_PREFIX}
    `,
  ]);
  return {
    postgresVersion: serverRows[0]?.version ?? 'unknown',
    tenantConnections: connectionRows[0]?.connections ?? 0,
    tenantDatabases: databaseRows[0]?.databases ?? 0,
    tenantDatabaseBytes: Number(sizeRows[0]?.sizeBytes ?? 0n),
    poolEntries: pool?.size() ?? 0,
    rssBytes: process.memoryUsage().rss,
  };
}

export async function tenantConnectionStates() {
  return registryPrisma.$queryRaw<Array<{
    state: string | null;
    backendType: string;
    applicationName: string;
    connections: number;
  }>>`
    WITH refreshed AS MATERIALIZED (SELECT pg_stat_clear_snapshot())
    SELECT state, backend_type AS "backendType", application_name AS "applicationName", COUNT(*)::int AS connections
    FROM pg_stat_activity, refreshed
    WHERE left(datname, length(${DATABASE_PREFIX})) = ${DATABASE_PREFIX}
    GROUP BY state, backend_type, application_name
    ORDER BY state, backend_type, application_name
  `;
}

async function tenantConnectionCount(): Promise<number> {
  const rows = await registryPrisma.$queryRaw<Array<{ connections: number }>>`
    WITH refreshed AS MATERIALIZED (SELECT pg_stat_clear_snapshot())
    SELECT COUNT(*)::int AS connections
    FROM pg_stat_activity, refreshed
    WHERE left(datname, length(${DATABASE_PREFIX})) = ${DATABASE_PREFIX}
  `;
  return rows[0]?.connections ?? 0;
}

export async function waitForPoolDrain(timeoutMs = 15_000): Promise<{ poolEntries: number; tenantConnections: number; elapsedMs: number }> {
  const startedAt = performance.now();
  const deadline = Date.now() + timeoutMs;
  let lastTenantConnections = -1;
  while (Date.now() < deadline) {
    const tenantConnections = await tenantConnectionCount();
    lastTenantConnections = tenantConnections;
    if ((pool?.size() ?? 0) === 0 && tenantConnections === 0) {
      return {
        poolEntries: pool?.size() ?? 0,
        tenantConnections,
        elapsedMs: Number((performance.now() - startedAt).toFixed(2)),
      };
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  const states = await tenantConnectionStates();
  throw new Error(`POOL_RELEASE_FAILED: poolEntries=${pool?.size() ?? 0}, tenantConnections=${lastTenantConnections}, states=${JSON.stringify(states)}, disconnects=${JSON.stringify({ calls: disconnectObservations.calls, completed: disconnectObservations.completed, errors: disconnectObservations.errors, events: disconnectObservations.events })}`);
}

export async function waitForPoolEntriesDrain(timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((pool?.size() ?? 0) === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error(`POOL_RELEASE_FAILED: poolEntries=${pool?.size() ?? 0}`);
}

export function requireCookie(response: JsonResponse, index: number): string {
  expect(response.status, `teacher ${index} login`).toBe(200);
  expect(response.body).toMatchObject({ ok: true });
  expect(response.cookie).toMatch(/^sessionToken=/);
  return response.cookie!;
}

export function requireSharedMemoIsolation(body: Record<string, unknown>, index: number): void {
  const data = body.data as { memos: Array<{ id: string; title: string; content: string }> };
  const fixtures = data.memos.filter((memo) => memo.title.startsWith(SHARED_MEMO_TITLE_PREFIX));
  if (index < SAME_ID_FIXTURE_TENANTS) {
    expect(fixtures, `tenant ${index} must see only its own same-ID fixture`).toHaveLength(1);
    expect(fixtures[0]).toMatchObject({
      id: SHARED_MEMO_ID,
      title: `${SHARED_MEMO_TITLE_PREFIX} ${index}`,
      content: `tenant-specific-value-${index}`,
    });
    return;
  }
  expect(fixtures, `tenant ${index} must not see another tenant's same-ID fixture`).toHaveLength(0);
}

beforeAll(async () => {
  const templateCheck = await registryPrisma.$queryRaw<Array<{ version: string }>>`SELECT current_setting('server_version') AS version`;
  expect(templateCheck[0]?.version).toMatch(/^17\./);
  // CREATE DATABASE ... TEMPLATE requires that the source have no sessions.
  await registryPrisma.$disconnect();

  const cloneStartedAt = performance.now();
  const clones = await mapWithLimit(tenantDatabaseNames, 4, async (databaseName) => {
    await pgTool('createdb', databaseName, 'teacher_platform');
    createdTenantDatabases.push(databaseName);
    return databaseName;
  });
  expect(clones).toHaveLength(TEACHER_COUNT);
  const cloneDurationMs = performance.now() - cloneStartedAt;

  const registryRows = await registryPrisma.teacherRegistry.createMany({
    data: teacherIds.map((id, index) => ({
      id,
      email: emails[index]!,
      passwordHash,
      displayName: `F20 合成教师 ${index + 1}`,
      databaseName: tenantDatabaseNames[index]!,
    })),
  });
  expect(registryRows.count).toBe(TEACHER_COUNT);

  const fixturePool = createObservedPool();

  const seedStartedAt = performance.now();
  const fixtureTenants = tenantDatabaseNames.slice(0, SAME_ID_FIXTURE_TENANTS);
  await mapWithLimit(fixtureTenants, SAME_ID_FIXTURE_TENANTS, async (databaseName, index) => {
    const tenantPrisma = await fixturePool.acquire(databaseName);
    try {
      await tenantPrisma.memo.create({
        data: {
          id: SHARED_MEMO_ID,
          teacherId: teacherIds[index]!,
          title: `${SHARED_MEMO_TITLE_PREFIX} ${index}`,
          content: `tenant-specific-value-${index}`,
          source: 'manual',
        },
      });
    } finally {
      fixturePool.release(databaseName);
    }
  });
  await fixturePool.closeAll();
  await waitForPoolDrain();
  process.stdout.write(`A04_ISOLATED_DB_SETUP ${JSON.stringify({
    tenantDatabasesCreated: clones.length,
    cloneDurationMs: Number(cloneDurationMs.toFixed(2)),
    fixtureSeedDurationMs: Number((performance.now() - seedStartedAt).toFixed(2)),
  })}\n`);

  pool = createObservedPool();
  const app = createApp(registryPrisma, {
    rawPrisma: registryPrisma,
    dbRouter: createDatabaseRouter({ registryPrisma, pool, registryCacheTtlMs: 0 }),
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
}, 300_000);

afterAll(async () => {
  const cleanupErrors: unknown[] = [];
  if (server?.listening) {
    try {
      await new Promise<void>((resolve, reject) => {
        server!.close((error) => error ? reject(error) : resolve());
        server!.closeAllConnections?.();
      });
    } catch (error) {
      cleanupErrors.push(error);
    }
  }
  try {
    await pool?.closeAll();
  } catch (error) {
    cleanupErrors.push(error);
  }
  try {
    await registryPrisma.webMutationReceipt.deleteMany({ where: { teacherId: { in: teacherIds } } });
    await registryPrisma.sessionStore.deleteMany({ where: { teacherId: { in: teacherIds } } });
    await registryPrisma.teacherRegistry.deleteMany({ where: { id: { in: teacherIds } } });
  } catch (error) {
    cleanupErrors.push(error);
  }
  try {
    await mapWithLimit([...createdTenantDatabases].reverse(), 4, async (databaseName) => pgTool('dropdb', databaseName));
    createdTenantDatabases = [];
  } catch (error) {
    cleanupErrors.push(error);
  }
  try {
    await registryPrisma.$disconnect();
  } catch (error) {
    cleanupErrors.push(error);
  }
  if (cleanupErrors.length > 0) throw new AggregateError(cleanupErrors, 'isolated database capacity cleanup failed');
}, 300_000);
