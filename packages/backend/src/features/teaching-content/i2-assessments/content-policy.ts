import type { TeachingContentDocument } from '@prisma/client';
import type { ContentRuntime, ContentTx } from '../runtime.js';
import { parseI2Config } from './config.js';
import { checkOnline } from './policy.js';
import { fault } from './types.js';

/** All existing content readers converge on canRead. Unknown configuration is
 * fail closed for external exams; ordinary local content never calls authority. */
export async function assertI2ContentReadable(runtime: ContentRuntime, tx: ContentTx, row: TeachingContentDocument):Promise<void> {
  const pack = await tx.i2AssessmentPackage.findFirst({ where:{teacherId:row.teacherId,examId:row.id} });
  if (!pack) return;
  if (!process.env.I2_PLATFORM_CONFIG_JSON) fault('i2_authority_unknown','authorization','外部试卷授权暂不可核验',503);
  const config = parseI2Config(process.env.I2_PLATFORM_CONFIG_JSON);
  // A fresh root tenant connection commits revocation observations separately
  // from any content write transaction that may subsequently roll back.
  if(runtime.getOwnerClient) {
    const lease=await runtime.getOwnerClient(row.teacherId);
    if('client' in lease) {try{await checkOnline({...runtime,config},runtime,lease.client,pack,'history');}finally{await lease.release();}}
    else await checkOnline({...runtime,config},runtime,lease,pack,'history');
  } else await checkOnline({...runtime,config},runtime,await runtime.getClient(),pack,'history');
}
