import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { createApp } from '../../../src/index.js';
import { createAuthService } from '../../../src/features/auth/index.js';
import { createDatabaseTrustedClock } from '../../../src/shared/trusted-clock/index.js';
import { acceptInvitation } from '../../helpers/invitations.js';
import { psqlMaintenance, psqlQuery, quoteIdentifier, quoteLiteral, runMigrateDeploy, withDatabase } from '../../../../ops/lib/pg-utils.mjs';
import type { Logger } from '../../../src/shared/logger/index.js';
import { createFieldCipherFromEnv } from '../../../src/shared/field-encryption/index.js';
import { createDeactivationRequestStore } from '../../../../ops/lib/deactivation-request-store.mjs';
import { currentRequestSource } from '../../../../ops/lib/deactivation-request-cli.mjs';

// Actual shared registry, auth, catalog, CLI and receipt store all use this one harness cluster.
const originalUrl = process.env.DATABASE_URL!;
const sharedUrl = withDatabase(new URL(originalUrl), 'teacher_platform');
const maintenanceUrl = withDatabase(sharedUrl, 'postgres');
const prisma = new PrismaClient({ datasourceUrl: sharedUrl.toString() });
const password = 'synthetic-privacy-password';
const originalBackupRoot = process.env.BACKUP_ROOT;
const originalRequestRoot = process.env.PRIVACY_DEACTIVATION_REQUEST_ROOT;
let root: string;
let requestRoot: string;
const databases: string[] = [];
const teachers: string[] = [];
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;
function app() {
  const authService = createAuthService({ prisma, clock: createDatabaseTrustedClock(prisma) });
  return createApp(prisma, { authService, logger, localSafeMode: true, rateLimitMiddleware: null, agentTeacherRateLimit: null,
    privacy: { authService, registryPrisma: prisma, deactivationRequestRoot: requestRoot, exportRoot: root, logger, confirmPhrase: 'DELETE-ME' },
    // Proves the lifecycle routes are mounted before tenant connection acquisition.
    dbRouter: async (_req, _res, next) => { next(new Error('Tenant router must not handle deactivation receipts')); },
  });
}
async function account(application: ReturnType<typeof app>, tag: string, dedicated = true) {
  const email = `privacy-flow-${tag}-${randomBytes(6).toString('hex')}@example.com`;
  const { response } = await acceptInvitation(application, prisma, { email, password, displayName: '合成注销教师' });
  expect(response.status).toBe(201);
  const id = response.body.data.teacher.id as string;
  teachers.push(id);
  const database = `teacher_db_privacy_${randomBytes(6).toString('hex')}`;
  if (dedicated) {
    psqlMaintenance(maintenanceUrl, `CREATE DATABASE ${quoteIdentifier(database)}`);
    databases.push(database); runMigrateDeploy(withDatabase(sharedUrl, database));
    await prisma.teacherRegistry.update({ where: { id }, data: { databaseName: database } });
  }
  return { id, email, database, cookie: response.headers['set-cookie'][0].split(';')[0] as string };
}
function exists(database: string) { return psqlMaintenance(maintenanceUrl, `SELECT oid FROM pg_database WHERE datname=${quoteLiteral(database)}`).length > 0; }
function maintain(id: string, requestId: string, window = true) {
  return spawnSync(process.execPath, [resolve('../../packages/ops/scripts/deactivate-teacher.mjs'), '--teacher-id', id, '--request-id', requestId,
    '--confirm', ...(window ? ['--maintenance-window'] : [])], { cwd: resolve('../..'), env: process.env, encoding: 'utf8', maxBuffer: 1024 * 1024, timeout: 120000 });
}
function minimal(data: Record<string, unknown>, email: string, owner: string) {
  expect(Object.keys(data).sort()).toEqual(expect.arrayContaining(['requestId', 'status', 'maintenanceRequired', 'requestedAt', 'updatedAt', 'receiptExpiresAt']));
  expect(Object.keys(data).every(key => ['requestId', 'status', 'maintenanceRequired', 'requestedAt', 'updatedAt', 'receiptExpiresAt', 'completedAt', 'failureCode'].includes(key))).toBe(true);
  const encoded = JSON.stringify(data);
  for (const secret of [email, owner, password, 'teacher_db_', 'teacher_platform', root, 'sessionToken', 'passwordHash', 'payloadCiphertext']) expect(encoded).not.toContain(secret);
}
function durableStore(a: { id: string; database: string }, settings: { leaseMs?: number; receiptTtlMs?: number } = {}) {
  const instance = { ...currentRequestSource(sharedUrl), teacherDatabaseName: a.database,
    teacherDatabaseOid: psqlMaintenance(maintenanceUrl, `SELECT oid::text FROM pg_database WHERE datname=${quoteLiteral(a.database)}`)[0] };
  const store = createDeactivationRequestStore({ root: requestRoot, cipher: createFieldCipherFromEnv(),
    now: async () => new Date(psqlMaintenance(maintenanceUrl, 'SELECT clock_timestamp()')[0]), ...settings });
  return { store, instance };
}
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'tp-privacy-flow-'));
  requestRoot = join(root, 'requests');
  process.env.DATABASE_URL = sharedUrl.toString();
  process.env.BACKUP_ROOT = root;
  process.env.PRIVACY_DEACTIVATION_REQUEST_ROOT = requestRoot;
});
afterAll(async () => {
  await prisma.$disconnect();
  for (const database of databases) {
    psqlMaintenance(maintenanceUrl, `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=${quoteLiteral(database)}`);
    psqlMaintenance(maintenanceUrl, `DROP DATABASE IF EXISTS ${quoteIdentifier(database)}`);
  }
  if (teachers.length) {
    const ids = teachers.map(quoteLiteral).join(',');
    psqlQuery(sharedUrl, 'teacher_platform', `DELETE FROM "SessionStore" WHERE "teacherId" IN (${ids}); DELETE FROM "TeacherRegistry" WHERE id IN (${ids})`);
  }
  process.env.DATABASE_URL = originalUrl;
  if (originalBackupRoot === undefined) delete process.env.BACKUP_ROOT; else process.env.BACKUP_ROOT = originalBackupRoot;
  if (originalRequestRoot === undefined) delete process.env.PRIVACY_DEACTIVATION_REQUEST_ROOT; else process.env.PRIVACY_DEACTIVATION_REQUEST_ROOT = originalRequestRoot;
  await rm(root, { recursive: true, force: true });
});

describe('F18 durable request → explicit maintenance → limited receipt', () => {
  it('email confirmation queues once, survives app restart, enforces owner and returns actual completed receipt after maintenance', async () => {
    let application = app();
    const a = await account(application, 'email');
    const b = await account(application, 'other', false);
    const body = { email: a.email, password, confirm: a.email };
    const accepted = await request(application).post('/api/v1/privacy/deactivate').set('Cookie', a.cookie).send(body);
    expect(accepted.status).toBe(202);
    expect(accepted.body.data.status).toBe('pending');
    const { receiptCredential, requestId } = accepted.body.data;
    expect(typeof receiptCredential).toBe('string');
    expect(exists(a.database)).toBe(true);
    expect(await prisma.teacherRegistry.findUnique({ where: { id: a.id } })).not.toBeNull();
    const duplicate = await request(application).post('/api/v1/privacy/deactivate').set('Cookie', a.cookie).send(body);
    expect(duplicate.status).toBe(202);
    expect(duplicate.body.data.requestId).toBe(requestId);
    expect(duplicate.body.data.receiptCredential).toBe(receiptCredential);
    application = app();
    const status = await request(application).get('/api/v1/privacy/deactivate/status').set('Cookie', a.cookie);
    expect(status.body.data).toMatchObject({ requestId, status: 'pending' });
    minimal(status.body.data, a.email, a.id);
    const cross = await request(application).get('/api/v1/privacy/deactivate/status').query({ teacherId: a.id }).set('Cookie', b.cookie);
    expect(cross.status).toBe(400);
    const other = await request(application).get('/api/v1/privacy/deactivate/status').set('Cookie', b.cookie);
    expect(other.body.data).toBeNull();
    const forgedOwner = await request(application).post('/api/v1/privacy/deactivate').set('Cookie', b.cookie).send({ ...body, teacherId: a.id });
    expect(forgedOwner.status).toBe(400);
    const wrong = await request(application).post('/api/v1/privacy/deactivate/result').set('Cookie', b.cookie).send({ credential: 'wrong' });
    expect(wrong.status).toBe(404); expect(wrong.headers['set-cookie']).toBeUndefined();
    expect((await request(application).get('/api/v1/auth/me').set('Cookie', b.cookie)).status).toBe(200);
    const pending = await request(application).post('/api/v1/privacy/deactivate/result').send({ credential: receiptCredential });
    expect(pending.body.data.status).toBe('pending'); minimal(pending.body.data, a.email, a.id);
    expect(pending.headers['cache-control']).toBe('no-store');
    expect((await request(application).get('/api/v1/privacy/deactivate/status')).status).toBe(401);
    await prisma.$disconnect();
    const refused = maintain(a.id, requestId, false);
    expect(refused.status).not.toBe(0); expect(exists(a.database)).toBe(true);
    const finished = maintain(a.id, requestId);
    expect(finished.status, finished.stderr).toBe(0);
    expect(exists(a.database)).toBe(false);
    application = app();
    expect(await prisma.teacherRegistry.findUnique({ where: { id: a.id } })).toBeNull();
    const completed = await request(application).post('/api/v1/privacy/deactivate/result').send({ credential: receiptCredential });
    expect(completed.status).toBe(200); expect(completed.body.data.status).toBe('completed'); minimal(completed.body.data, a.email, a.id);
    expect((await request(application).get('/api/v1/auth/me').set('Cookie', a.cookie)).status).toBe(401);
    expect((await request(application).get('/api/v1/auth/me').set('Cookie', b.cookie)).status).toBe(200);
    await prisma.$disconnect();
    const repeated = maintain(a.id, requestId);
    expect(repeated.status, repeated.stderr).toBe(0);
    expect(logger.info).toHaveBeenCalledWith('privacy action', expect.objectContaining({ actor: a.id, action: 'privacy.deactivate', requestId, status: 'pending' }));
  }, 240000);

  it('fixed phrase acceptance never deletes online; a real maintenance actor conflict stays failed/unknown and readable after restart', async () => {
    let application = app(); const a = await account(application, 'phrase');
    const accepted = await request(application).post('/api/v1/privacy/deactivate').set('Cookie', a.cookie).send({ email: a.email, password, confirm: 'DELETE-ME' });
    expect(accepted.status).toBe(202); expect(accepted.body.data.status).toBe('pending'); expect(exists(a.database)).toBe(true);
    // The real shared Prisma connection is deliberately retained. CLI must refuse it, never kill it.
    const failed = maintain(a.id, accepted.body.data.requestId);
    expect(failed.status).not.toBe(0); expect(exists(a.database)).toBe(true);
    application = app();
    const receipt = await request(application).post('/api/v1/privacy/deactivate/result').send({ credential: accepted.body.data.receiptCredential });
    expect(receipt.status).toBe(200);
    expect(receipt.body.data.status).toBe('failed');
    minimal(receipt.body.data, a.email, a.id);
    expect(await prisma.$queryRaw`SELECT 1`).toBeDefined();
  }, 240000);

  it('durable worker lease expiry reads unknown without retry; expired read-only credential is uniformly rejected', async () => {
    let application = app(); const a = await account(application, 'lease');
    const accepted = await request(application).post('/api/v1/privacy/deactivate').set('Cookie', a.cookie).send({ email: a.email, password, confirm: a.email });
    expect(accepted.status).toBe(202);
    // Leave enough headroom for Windows OS-lock worker startup under the full gate.
    const { store, instance } = durableStore(a, { leaseMs: 15000 });
    const binding = { ownerId: a.id, instance, requestId: accepted.body.data.requestId };
    const claim = await store.claim(binding); // A worker acquired a real durable lease; it never executes deletion.
    const processing = await request(application).post('/api/v1/privacy/deactivate/result').send({ credential: accepted.body.data.receiptCredential });
    expect(processing.body.data.status).toBe('processing');
    const databaseNow = new Date(psqlMaintenance(maintenanceUrl, 'SELECT clock_timestamp()')[0]).getTime();
    await new Promise(resolveWait => setTimeout(resolveWait, Math.max(0, Date.parse(claim.leaseExpiresAt) - databaseNow) + 200));
    application = app();
    const unknown = await request(application).get('/api/v1/privacy/deactivate/status').set('Cookie', a.cookie);
    expect(unknown.body.data.status).toBe('unknown');
    const replay = await request(application).post('/api/v1/privacy/deactivate').set('Cookie', a.cookie).send({ email: a.email, password, confirm: a.email });
    expect(replay.body.data).toMatchObject({ requestId: binding.requestId, status: 'unknown' });
    expect((await store.getInternal(binding)).attempt).toBe(1);
    expect(exists(a.database)).toBe(true);
    const b = await account(application, 'expiry');
    const short = durableStore(b, { receiptTtlMs: 1000 });
    const receipt = await short.store.accept({ ownerId: b.id, instance: short.instance, requestId: randomUUID() });
    await new Promise(resolveWait => setTimeout(resolveWait, 1200));
    const expired = await request(app()).post('/api/v1/privacy/deactivate/result').send({ credential: receipt.receiptCredential });
    expect(expired.status).toBe(404); expect(expired.headers['set-cookie']).toBeUndefined();
    expect(JSON.stringify(expired.body)).not.toContain(b.id);
    expect((await request(app()).get('/api/v1/auth/me').set('Cookie', b.cookie)).status).toBe(200);
  }, 240000);
});
