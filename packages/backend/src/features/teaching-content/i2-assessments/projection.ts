import type { I2Package } from './contract.js';
import { TRANSPORT, type Envelope } from './types.js';

/** One authoritative frozen projection, reused by registration and recovery
 * verification. External references are never platform sourceDocuments. */
export function frozenExamPayload(pack:I2Package,envelope:Envelope,packageId:string,items:Array<{itemId:string,questionId:string}>) {
  const questions=pack.payload.releaseSnapshot.items.map(item=>{
    const mapping=items.find(x=>x.itemId===item.itemId);
    if(!mapping)throw new Error('I2 item mapping missing');
    return {id:mapping.questionId,label:String(item.displayNumber),fullScore:item.maxScore,type:item.classification.type,knowledgePoints:item.source.payload.question.tags.knowledge,questionRef:item.questionRef,questionPublicationRef:item.questionPublicationRef,itemId:item.itemId,sourceQuestion:item.source.payload.question};
  });
  return {title:pack.payload.releaseSnapshot.title,questions,frozen:true,externalAssessment:{packageId,assessmentRef:envelope.assessmentRef,payloadDigest:pack.payloadDigest,contractVersion:TRANSPORT},template:pack.payload.releaseSnapshot.template,scoring:pack.payload.releaseSnapshot.scoring,totalScore:pack.payload.releaseSnapshot.totalScore};
}
