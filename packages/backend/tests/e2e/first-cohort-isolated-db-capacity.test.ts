import { describe, expect, it } from 'vitest';
import { DatabasePoolLimitError } from '../../src/shared/database-pool/index.js';
import {
  ID_PREFIX,
  MAX_IN_FLIGHT_TEACHERS,
  NOTE_PREFIX,
  PASSWORD,
  POOL_IDLE_TTL_MS,
  POOL_MAX_CLIENTS,
  POOL_SWEEP_INTERVAL_MS,
  TEACHER_COUNT,
  clusterSnapshot,
  diagnosticEpoch,
  disconnectObservations,
  emails,
  jsonRequest,
  latencySamples,
  mapWithLimit,
  maximumPoolEntriesObserved,
  observePoolSize,
  percentile,
  pool,
  requireCookie,
  requireSharedMemoIsolation,
  statusCounts,
  tenantDatabaseNames,
  tenantConnectionStates,
  waitForPoolDrain,
  waitForPoolEntriesDrain,
} from './first-cohort-isolated-db-capacity-harness.js';
describe('F20 first cohort: 150 independent tenant database capacity', () => {
  it('routes real workspace reads and writes to 150 isolated databases and releases capped connections', async () => {
    const testStartedAt = performance.now();
    const startResources = await clusterSnapshot();

    const capLeases: string[] = [];
    const capStartedAt = performance.now();
    await mapWithLimit(tenantDatabaseNames.slice(0, POOL_MAX_CLIENTS), POOL_MAX_CLIENTS, async (databaseName) => {
      const tenantPrisma = await pool!.acquire(databaseName);
      capLeases.push(databaseName);
      observePoolSize();
      await tenantPrisma.$queryRaw`SELECT current_database()`;
    });
    expect(pool!.size()).toBe(POOL_MAX_CLIENTS);
    let capError: unknown;
    try {
      await pool!.acquire(tenantDatabaseNames[POOL_MAX_CLIENTS]!);
    } catch (error) {
      capError = error;
    }
    expect(capError).toBeInstanceOf(DatabasePoolLimitError);
    const capSnapshot = await clusterSnapshot();
    expect(capSnapshot.tenantConnections).toBeGreaterThanOrEqual(POOL_MAX_CLIENTS);
    expect(capSnapshot.tenantConnections).toBeLessThanOrEqual(POOL_MAX_CLIENTS);
    const capConnectionStates = await tenantConnectionStates();
    const capElapsedMs = performance.now() - capStartedAt;
    for (const databaseName of capLeases) pool!.release(databaseName);
    const capReleaseAtMs = Number((performance.now() - diagnosticEpoch).toFixed(2));
    let capDrain: Awaited<ReturnType<typeof waitForPoolDrain>>;
    try {
      capDrain = await waitForPoolDrain();
    } catch (error) {
      const capFailureAtMs = Number((performance.now() - diagnosticEpoch).toFixed(2));
      process.stdout.write(`A04_POOL_RELEASE_DIAGNOSTIC ${JSON.stringify({
        capReleaseAtMs,
        capFailureAtMs,
        poolEntries: pool?.size() ?? 0,
        activeTenantConnections: await tenantConnectionStates(),
        disconnects: {
          calls: disconnectObservations.calls,
          completed: disconnectObservations.completed,
          errors: disconnectObservations.errors,
          duringCapWait: disconnectObservations.events.filter((event) => event.atMs >= capReleaseAtMs && event.atMs <= capFailureAtMs),
        },
      })}\n`);
      throw error;
    }

    const cookies = await mapWithLimit(emails, MAX_IN_FLIGHT_TEACHERS, async (email, index) => {
      const response = await jsonRequest('login', '/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password: PASSWORD }),
      });
      return requireCookie(response, index);
    });

    for (let batchStart = 0; batchStart < cookies.length; batchStart += MAX_IN_FLIGHT_TEACHERS) {
      const batch = cookies.slice(batchStart, batchStart + MAX_IN_FLIGHT_TEACHERS);
      await mapWithLimit(batch, MAX_IN_FLIGHT_TEACHERS, async (cookie, batchIndex) => {
        const index = batchStart + batchIndex;
        const note = `${NOTE_PREFIX} ${index}`;
        const write = await jsonRequest('workspace-write', '/api/v1/workspace-web/memos', {
          method: 'POST',
          headers: { cookie },
          body: JSON.stringify({ clientRequestId: `${ID_PREFIX}_memo_${index}`, text: note }),
        });
        expect(write.status, `tenant ${index} business write`).toBe(200);
        expect(write.body).toMatchObject({ ok: true });

        const after = await jsonRequest('workspace-read-after', '/api/v1/workspace-web/state', {
          headers: { cookie },
        });
        expect(after.status, `tenant ${index} workspace reread`).toBe(200);
        requireSharedMemoIsolation(after.body, index);
        const data = after.body.data as { memos: Array<{ title: string }> };
        expect(data.memos.filter((memo) => memo.title.startsWith(NOTE_PREFIX)).map((memo) => memo.title)).toEqual([note]);
      });
      await waitForPoolEntriesDrain();
    }

    const poolDrain = await waitForPoolDrain();
    const endResources = await clusterSnapshot();
    expect(endResources.postgresVersion).toMatch(/^17\./);
    expect(endResources.tenantDatabases).toBe(TEACHER_COUNT);
    expect(poolDrain).toMatchObject({ poolEntries: 0, tenantConnections: 0 });
    expect(maximumPoolEntriesObserved).toBeLessThanOrEqual(POOL_MAX_CLIENTS);

    const latency = Object.fromEntries([...latencySamples.entries()].map(([operation, values]) => [operation, {
      count: values.length,
      p50Ms: percentile(values, 0.50),
      p95Ms: percentile(values, 0.95),
      p99Ms: percentile(values, 0.99),
      maxMs: Number(Math.max(...values).toFixed(2)),
    }]));
    const statuses = Object.fromEntries([...statusCounts.entries()].map(([operation, counts]) => [
      operation,
      Object.fromEntries(counts.entries()),
    ]));
    process.stdout.write(`A04_FIRST_COHORT_ISOLATED_DB_CAPACITY_EVIDENCE ${JSON.stringify({
      scope: 'temporary PostgreSQL 17 cluster; 150 separate tenant databases cloned from migrated synthetic template; HTTP login/workspace reads/writes; no model or WeChat calls',
      tenantCount: TEACHER_COUNT,
      tenantDatabaseCount: endResources.tenantDatabases,
      maxConcurrentTeacherJourneys: MAX_IN_FLIGHT_TEACHERS,
      pool: {
        maxClients: POOL_MAX_CLIENTS,
        idleTtlMs: POOL_IDLE_TTL_MS,
        sweepIntervalMs: POOL_SWEEP_INTERVAL_MS,
        maximumEntriesObserved: maximumPoolEntriesObserved,
        tenantConnectionsAtCap: capSnapshot.tenantConnections,
        connectionStatesAtCap: capConnectionStates,
        capRejection: capError instanceof Error ? capError.name : 'unknown',
        capDrain,
        finalDrain: poolDrain,
        disconnects: {
          calls: disconnectObservations.calls,
          completed: disconnectObservations.completed,
          errors: disconnectObservations.errors,
        },
      },
      timing: {
        poolCapAcquisitionMs: Number(capElapsedMs.toFixed(2)),
        elapsedMs: Number((performance.now() - testStartedAt).toFixed(2)),
      },
      resources: {
        rssStartBytes: startResources.rssBytes,
        rssEndBytes: endResources.rssBytes,
        tenantDatabaseBytes: endResources.tenantDatabaseBytes,
        tenantConnectionsStart: startResources.tenantConnections,
        tenantConnectionsEnd: endResources.tenantConnections,
      },
      latency,
      statuses,
      limitations: [
        'Accelerated idle TTL and sweep interval are test settings; this does not measure the production 30-minute idle policy.',
        'Results describe this synthetic PostgreSQL 17 instance and local host only, not production capacity or network latency.',
      ],
    })}\n`);
  }, 300_000);
});
