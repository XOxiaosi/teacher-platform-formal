import type { PrismaClient } from '@prisma/client';
import { fault } from './types.js';

/** Security deadlines need elapsed transaction time. PostgreSQL's
 * CURRENT_TIMESTAMP is fixed at BEGIN; clock_timestamp() reads the database's
 * current wall clock on this same connection without leasing another client. */
export async function trustedI2Now(db:Pick<PrismaClient,'$queryRaw'>):Promise<Date> {
  try {
    const rows=await db.$queryRaw<Array<{now:Date}>>`SELECT clock_timestamp() AS "now"`;
    const now=rows[0]?.now;
    if(!(now instanceof Date)||!Number.isFinite(now.getTime()))throw new Error('invalid database time');
    return now;
  } catch { fault('i2_clock_unavailable','authorization','数据库可信实时钟暂不可用',503); }
}
