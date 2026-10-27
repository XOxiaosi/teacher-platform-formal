import { Prisma } from '@prisma/client';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { createFieldCipherFromEnv, type FieldCipher } from '../../shared/field-encryption/index.js';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import type { PrivacyRouterOptions } from './privacy.routes.js';

export interface PublicDeactivationRequest {
  requestId: string;
  status: 'pending' | 'processing' | 'failed' | 'unknown' | 'completed';
  requestedAt: string;
  updatedAt: string;
  maintenanceRequired: true;
  receiptExpiresAt: string;
  completedAt?: string;
  failureCode?: string;
}
interface Instance {
  systemIdentifier: string; sharedDatabaseOid: string; host: string; port: string;
  teacherDatabaseName: string; teacherDatabaseOid: string;
}
interface Store {
  accept(input: { ownerId: string; requestId: string; instance: Instance }): Promise<{ request: PublicDeactivationRequest; receiptCredential: string }>;
  getOwner(input: { ownerId: string; instance: Instance }): Promise<PublicDeactivationRequest | null>;
  getResult(input: { receiptCredential: string }): Promise<PublicDeactivationRequest | null>;
}
interface StoreModule {
  createDeactivationRequestStore(input: { root?: string; cipher: FieldCipher; now: () => Promise<Date> }): Store;
}

export function createPrivacyDeactivationService(options: PrivacyRouterOptions) {
  let loaded: Promise<Store> | undefined;
  const clock = createDatabaseTrustedClock(options.registryPrisma);
  const store = () => loaded ??= (async () => {
    const cipher = createFieldCipherFromEnv();
    if (!cipher) throw new Error('Request encryption unavailable');
    const module = await import(pathToFileURL(resolve(__dirname, '../../../../../packages/ops/lib/deactivation-request-store.mjs')).href) as StoreModule;
    const root = options.deactivationRequestRoot ?? (!process.env.PRIVACY_DEACTIVATION_REQUEST_ROOT && !process.env.BACKUP_ROOT && options.exportRoot
      ? resolve(options.exportRoot, 'privacy-deactivation-requests') : undefined);
    return module.createDeactivationRequestStore({ root, cipher, now: async () => {
      const result = await clock.now();
      if (!result.ok) throw new Error('Trusted request time unavailable');
      return result.value;
    } });
  })().catch(error => { loaded = undefined; throw error; });
  async function instance(ownerId: string): Promise<Instance> {
    const teacher = await options.registryPrisma.teacherRegistry.findUnique({ where: { id: ownerId }, select: { databaseName: true } });
    if (!teacher) throw new Error('Account unavailable');
    const connection = new URL(process.env.DATABASE_URL ?? '');
    const rows = await options.registryPrisma.$queryRaw<Array<{ systemIdentifier: string; sharedDatabaseOid: string; teacherDatabaseOid: string | null; databaseName: string }>>(Prisma.sql`
      SELECT (SELECT system_identifier::text FROM pg_control_system()) AS "systemIdentifier",
        (SELECT oid::text FROM pg_database WHERE datname=current_database()) AS "sharedDatabaseOid",
        (SELECT oid::text FROM pg_database WHERE datname=${teacher.databaseName}) AS "teacherDatabaseOid",
        current_database() AS "databaseName"`);
    const row = rows[0];
    if (!row || row.databaseName !== decodeURIComponent(connection.pathname.slice(1)) || !row.teacherDatabaseOid || !row.systemIdentifier || !row.sharedDatabaseOid) throw new Error('Database identity unavailable');
    return { systemIdentifier: row.systemIdentifier, sharedDatabaseOid: row.sharedDatabaseOid,
      host: connection.hostname, port: connection.port || '5432', teacherDatabaseName: teacher.databaseName, teacherDatabaseOid: row.teacherDatabaseOid };
  }
  return {
    async accept(ownerId: string, requestId: string) { return (await store()).accept({ ownerId, requestId, instance: await instance(ownerId) }); },
    async getOwner(ownerId: string) { return (await store()).getOwner({ ownerId, instance: await instance(ownerId) }); },
    async getResult(receiptCredential: string) { return (await store()).getResult({ receiptCredential }); },
  };
}
