/** Use the owning backend's fixed validator and its single exam projection.
 * Stored ciphertext authenticates facts; plain SQL links still need validation. */
import { isAbsolute } from 'node:path';

function deny(message) { throw new Error(`I2恢复校验失败：${message}`); }
export async function validateI2Import(tables,environment=process.env) {
  const rows=tables.I2AssessmentPackage??[];
  for(const document of tables.TeachingContentDocument??[]) {
    const payload=document.payloadCiphertext;
    if(payload&&(payload.frozen===true||Object.hasOwn(payload,'externalAssessment'))
      &&!rows.some(row=>row.examId===document.id&&row.teacherId===document.teacherId&&row.state==='registered')) deny('孤立外部冻结试卷缺少合法I2包映射');
  }
  if(!rows.length) return;
  let configuration;
  try {configuration=JSON.parse(environment.I2_PLATFORM_CONFIG_JSON??'');}catch {deny('缺少固定校验器配置');}
  if(typeof configuration.python!=='string'||!isAbsolute(configuration.python)) deny('python必须为已配置的绝对路径');
  let contract,projection,types;
  try {
    [contract,projection,types]=await Promise.all([
      import('../../backend/dist/features/teaching-content/i2-assessments/contract.js'),
      import('../../backend/dist/features/teaching-content/i2-assessments/projection.js'),
      import('../../backend/dist/features/teaching-content/i2-assessments/types.js'),
    ]);
  } catch {deny('后端固定校验器或投影未构建');}
  const {same,validateEnvelope}=types;
  const documents=new Map(tables.TeachingContentDocument.map(row=>[row.id,row]));
  const packages=new Map(rows.map(row=>[row.id,row]));
  function base(receipt,envelope) {
    return receipt&&receipt.contractVersion===envelope.contractVersion&&receipt.receiverSystem===envelope.receiverSystem
      &&receipt.producer===envelope.producer&&same(receipt.teacherIdentityRef,envelope.teacherIdentityRef)
      &&same(receipt.assessmentRef,envelope.assessmentRef)&&receipt.payloadDigest===envelope.payloadDigest
      &&same(receipt.transport,{transferId:envelope.transferId,attemptId:envelope.attemptId})
      &&typeof receipt.receiptId==='string'&&typeof receipt.platformTeacherId==='string';
  }
  function migrationFor(row,received,registered) {
    return (tables.WebMutationReceipt??[]).some(receipt=> {
      const audit=receipt.ciphertext?.restoration;
      return audit?.targetTeacherId===row.teacherId&&audit.i2Mappings?.some(mapping=>mapping.packageId===row.id&&mapping.examId===row.examId
        &&mapping.documentVersion===row.documentVersion&&same(mapping.originalRegistrationReceipt,registered)
        &&(same(mapping.originalReceiveReceipt,received)||(!mapping.originalReceiveReceipt&&audit.sourceTeacherId===received.platformTeacherId&&mapping.sourcePackageId===received.packageId)));
    });
  }
  for(const row of rows) {
    const envelope=row.envelopeCiphertext,received=row.receiveReceiptCiphertext,registered=row.registrationReceiptCiphertext;
    validateEnvelope(envelope);
    const pack=await contract.validatePackage(row.packageCiphertext,configuration.python);
    if(pack.payloadDigest!==row.payloadDigest||row.payloadDigest!==envelope.payloadDigest||!same(pack.payload.assessmentRef,envelope.assessmentRef)) deny('包、摘要与交接身份不一致');
    const identity=contract.hash(JSON.stringify([envelope.producer,envelope.assessmentRef.system,envelope.assessmentRef.id,envelope.assessmentRef.releaseVersion]));
    if(row.identityKey!==identity) deny('固定版本身份索引不一致');
    if(!base(received,envelope)||received.phase!=='receive'||received.status!=='received') deny('原接收事实无效');
    const original=received.platformTeacherId===row.teacherId&&received.packageId===row.id;
    if(!original&&!migrationFor(row,received,registered)) deny('本地映射不匹配原签发事实且无可信迁移台账');
    if(row.state==='pending') continue;
    const exam=documents.get(row.examId),items=registered?.items,sourceItems=pack.payload.releaseSnapshot.items;
    if(!base(registered,envelope)||registered.phase!=='registration'||registered.status!=='registered'
      ||registered.receiveReceiptId!==received.receiptId||registered.platformTeacherId!==received.platformTeacherId
      ||registered.packageId!==received.packageId||registered.documentVersion!==1||row.documentVersion!==1
      ||(original&&registered.examId!==row.examId)||!Array.isArray(items)||items.length!==sourceItems.length
      ||new Set(items.map(item=>item.questionId)).size!==items.length
      ||items.some((item,index)=>item.itemId!==sourceItems[index].itemId||typeof item.questionId!=='string'||!item.questionId)) deny('原登记回执或稳定题项映射无效');
    const expected=projection.frozenExamPayload(pack,envelope,row.id,items);
    if(!exam||exam.kind!=='exam'||exam.version!==1||exam.visibility!=='private'||exam.studentId!=null||exam.parentId!=null||exam.deletedAtTs!=null||!same(exam.payloadCiphertext,expected)) deny('冻结试卷与固定包、题项分值或来源不一致');
    const versions=(tables.TeachingContentVersion??[]).filter(version=>version.documentId===exam.id);
    if(versions.length!==1||versions[0].version!==1||versions[0].teacherId!==row.teacherId) deny('冻结试卷历史版本不完整');
    const snapshot=versions[0].snapshotCiphertext;
    if(snapshot.id!==exam.id||snapshot.teacherId!==row.teacherId||snapshot.kind!=='exam'||snapshot.version!==1||!same(snapshot.payload,expected)) deny('冻结历史快照与固定包不一致');
    if((tables.TeachingContentOriginal??[]).some(original=>original.documentId===exam.id)) deny('冻结试卷含未声明原件旁路');
  }
  for(const attempt of tables.I2AssessmentAttempt??[]) {
    if(attempt.packageId==null) continue;
    const row=packages.get(attempt.packageId);
    if(!same(attempt.receiptCiphertext,row.receiveReceiptCiphertext)) deny('运输尝试回执不是原接收事实');
  }
  for(const operation of tables.I2AssessmentOperation??[]) {
    const row=packages.get(operation.packageId),result=operation.resultCiphertext;
    if(result?.receipt&&!same(result.receipt,row.registrationReceiptCiphertext)) deny('操作回执与登记事实不一致');
    if(result?.document) {
      const exam=documents.get(row.examId);
      if(result.document.id!==exam?.id||result.document.teacherId!==row.teacherId||result.document.version!==1||!same(result.document.payload,exam.payloadCiphertext)) deny('操作结果试卷与冻结正文不一致');
    }
  }
}
