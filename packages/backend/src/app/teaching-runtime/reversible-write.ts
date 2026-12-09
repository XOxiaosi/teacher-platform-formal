import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import { Prisma } from '@prisma/client';
import { decryptFieldValue, decryptJsonFieldValue, encryptFieldValue, encryptJsonFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import { createLessonLedgerService } from '../../features/payments/index.js';

// Explicit business allowlist: never snapshot accounts, chats, credentials, usage or audit.
const names = new Set(['Student', 'Schedule', 'ScheduleParticipant', 'RecurrenceRule', 'RecurrenceRuleParticipant',
  'ScheduleRevision', 'Lesson', 'Payment', 'LessonLedgerEntry', 'ScheduleCompletionSnapshot',
  'LessonStatusCorrectionConfirmation', 'LessonLedgerAdjustmentConfirmation', 'Memo', 'StudentSourceRecord',
  'StudentRecord', 'AssessmentDetail', 'CommunicationDetail', 'ParentFeedback', 'FeedbackContextSnapshot',
  'FeedbackEvidence', 'FeedbackDraftTask', 'FeedbackDraftAttempt', 'TeacherWorkspacePreference', 'CaptureCandidate', 'AINote', 'TeachingContentDocument', 'TeachingContentVersion',
  'TeachingContentStudent', 'TeachingContentOriginal', 'TeachingContentReceipt', 'TeachingContentGrant']);
const models = Prisma.dmmf.datamodel.models.filter(m => names.has(m.name) && m.fields.some(f => f.name === 'teacherId'));
const ordered: typeof models = [];
function visit(m: typeof models[number], active = new Set<string>()) {
  if (ordered.includes(m) || active.has(m.name)) return;
  active.add(m.name);
  for (const f of m.fields.filter(f => f.relationFromFields?.length)) {
    const parent = models.find(p => p.name === f.type);
    if (parent) visit(parent, active);
  }
  ordered.push(m);
}
models.forEach(m => visit(m));
const table = (name: string) => {
  const m = models.find(m => m.name === name);
  if (!m) throw new Error('UNDO_TABLE_NOT_ALLOWED');
  return Prisma.raw(`"${m.dbName ?? m.name}"`);
};
type Row = Record<string, unknown> & { id: string; teacherId: string };
export type BusinessSnapshot = Record<string, Row[]>;
export type WritePatch = Array<{ table: string; id: string; before: Row | null; after: Row | null }>;
const same = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) return JSON.stringify(a) === JSON.stringify(b);
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>;
  return Object.keys(x).length === Object.keys(y).length && Object.keys(x).every(k => same(x[k], y[k]));
};
export async function captureBusiness(tx: Prisma.TransactionClient, teacherId: string): Promise<BusinessSnapshot> {
  const result: BusinessSnapshot = {};
  for (const m of ordered) {
    const rows = await tx.$queryRaw<Array<{ row: Row }>>(Prisma.sql`SELECT to_jsonb(t) AS row FROM ${table(m.name)} t WHERE "teacherId" = ${teacherId}`);
    result[m.name] = rows.map(r => r.row);
  }
  return result;
}
export function diffBusiness(before: BusinessSnapshot, after: BusinessSnapshot): WritePatch {
  return ordered.flatMap(m => {
    const old = new Map((before[m.name] ?? []).map(r => [r.id ?? r.teacherId, r]));
    const next = new Map((after[m.name] ?? []).map(r => [r.id ?? r.teacherId, r]));
    return [...new Set([...old.keys(), ...next.keys()])].flatMap(id => same(old.get(id), next.get(id)) ? []
      : [{ table: m.name, id, before: old.get(id) ?? null, after: next.get(id) ?? null }]);
  });
}
export async function writeReversibleReceipt(tx: Prisma.TransactionClient, cipher: FieldCipher, input: {
  teacherId: string; requestKey: string; summary: string; before: BusinessSnapshot; now: Date; result?: Record<string, unknown>;
}) {
  const after = await captureBusiness(tx, input.teacherId);
  const patch = diffBusiness(input.before, after);
  const studentIds = new Set<string>();
  for (const p of patch) {
    const row = p.after ?? p.before!;
    if (p.table === 'Student') studentIds.add(p.id);
    if (typeof row.studentId === 'string') studentIds.add(row.studentId);
  }
  const students = (after.Student ?? []).filter(s => studentIds.has(s.id));
  const date = new Date(input.now.getTime() + 28_800_000).toISOString().slice(0, 10);
  const balances: string[] = [];
  if (patch.some(p => ['Payment', 'LessonLedgerEntry', 'Lesson'].includes(p.table))) {
    const ledger = createLessonLedgerService({ getClient: async () => tx, cipher });
    for (const s of students) {
      const balance = await ledger.calculateBalance({ teacherId: input.teacherId, studentId: s.id });
      if (!balance.ok) throw new Error('RECEIPT_BALANCE_READ_FAILED');
      balances.push(`${decryptFieldValue(cipher, String(s.name))}剩余 ${balance.value.remaining} 课时`);
    }
  }
  const missingGrade = students.some(s => !s.grade) && patch.some(p => p.table === 'Student' && !p.before) ? '；年级待补全，方便时补充一下？' : '';
  const priceChanges = patch.filter(p=>p.table==='Student' && p.before && p.after && p.before.unitPriceCents!==p.after.unitPriceCents)
    .map(p=>`单价 ${typeof p.before!.unitPriceCents==='number' ? `${p.before!.unitPriceCents/100}元/节` : '未设置'} → ${typeof p.after!.unitPriceCents==='number' ? `${p.after!.unitPriceCents/100}元/节` : '未设置'}`);
  const fees = patch.filter(p=>p.table==='Lesson' && p.after?.status==='attended' && p.before?.status!=='attended' && typeof p.after.lessonFeeCents==='number')
    .map(p=>`${decryptFieldValue(cipher,String(students.find(s=>s.id===p.after!.studentId)?.name ?? '学生'))}本次课费 ${Number(p.after!.lessonFeeCents)/100} 元`);
  const summary = `${date}，${students.map(s => decryptFieldValue(cipher, String(s.name))).join('、') || '教师工作区'}：${input.summary}${balances.length ? `；${balances.join('；')}` : ''}${missingGrade}${priceChanges.length ? `；${priceChanges.join('；')}` : ''}${fees.length ? `；${fees.join('；')}` : ''}`;
  const receipt = await tx.aiWriteReceipt.create({ data: { teacherId: input.teacherId, requestKey: input.requestKey,
    summary: encryptFieldValue(cipher, summary), patch: encryptJsonFieldValue(cipher, input.result === undefined ? patch : { patch, result: input.result }) as Prisma.InputJsonValue, createdAtTs: input.now } });
  return { summary, writeId: receipt.id };
}

/** Caller owns a serializable transaction. Changed data aborts the entire undo. */
const keyColumn = (name: string) => Prisma.raw(`"${models.find(m => m.name === name)!.fields.find(f => f.isId)!.name}"`);
export async function restoreWrite(tx: Prisma.TransactionClient, cipher: FieldCipher, teacherId: string, writeId?: string) {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${teacherId}))::text`;
  const receipt = await tx.aiWriteReceipt.findFirst({ where: { teacherId, ...(writeId ? { id: writeId } : { undoneAtTs: null }) }, orderBy: [{ createdAtTs: 'desc' }, { id: 'desc' }] });
  if (!receipt) throw new Error('没有可撤回的写入');
  if (receipt.undoneAtTs) return { writeId: receipt.id, summary: '这条写入已撤回，未重复操作', saved: true };
  const stored = decryptJsonFieldValue(cipher, receipt.patch);
  const patch = (Array.isArray(stored) ? stored : stored && typeof stored === 'object' && 'patch' in stored ? stored.patch : null) as WritePatch;
  if (!Array.isArray(patch)) throw new Error('撤回记录无法核验');
  for (const p of patch) if (p.table === 'Payment') {
    if (p.before && !('status' in p.before)) p.before.status = 'normal';
    if (p.after && !('status' in p.after)) p.after.status = 'normal';
  }
  const current = await captureBusiness(tx, teacherId);
  for (const p of patch) {
    if ((p.before && p.before.teacherId !== teacherId) || (p.after && p.after.teacherId !== teacherId)
      || !same((current[p.table] ?? []).find(r => (r.id ?? r.teacherId) === p.id) ?? null, p.after)) throw new Error('数据已有后续修改，请先撤回后续写入');
  }
  const retainedEntries = patch.filter(p => p.table === 'LessonLedgerEntry' && !p.before && p.after
    && ['purchase', 'attendance_deduction', 'attendance_reversal', 'refund', 'gift', 'manual_adjustment'].includes(String(p.after.entryType)));
  const retainedParents = new Map<string, Set<string>>();
  for (const p of retainedEntries) for (const [field, name] of [['paymentId', 'Payment'], ['lessonId', 'Lesson'], ['adjustmentConfirmationId', 'LessonLedgerAdjustmentConfirmation'], ['statusCorrectionConfirmationId', 'LessonStatusCorrectionConfirmation']] as const) {
    const id = p.after![field];
    if (typeof id === 'string') retainedParents.set(name, new Set([...(retainedParents.get(name) ?? []), id]));
  }
  const retained = (p: WritePatch[number]) => p.table === 'Payment' || retainedEntries.includes(p) || !!retainedParents.get(p.table)?.has(p.id);
  // Restore missing parents, then existing rows, then remove newly created children first.
  for (const p of patch.filter(p => p.before && !p.after)) {
    await tx.$executeRaw(Prisma.sql`INSERT INTO ${table(p.table)} SELECT * FROM jsonb_populate_record(NULL::${table(p.table)}, ${JSON.stringify(p.before)}::jsonb)`);
  }
  for (const p of patch.filter(p => p.before && p.after)) {
    const columns = Object.keys(p.before!).filter(k => k !== models.find(m => m.name === p.table)!.fields.find(f => f.isId)!.name);
    const assignments = columns.map(k => Prisma.sql`${Prisma.raw(`"${k}"`)} = r.${Prisma.raw(`"${k}"`)}`);
    await tx.$executeRaw(Prisma.sql`UPDATE ${table(p.table)} t SET ${Prisma.join(assignments)} FROM jsonb_populate_record(NULL::${table(p.table)}, ${JSON.stringify(p.before)}::jsonb) r WHERE t.${keyColumn(p.table)} = ${p.id} AND t."teacherId" = ${teacherId}`);
  }
  for (const p of [...patch].reverse().filter(p => !p.before)) {
    if (retained(p)) {
      if (p.table === 'Lesson') await tx.lesson.update({ where: { id: p.id }, data: { status: 'pending', billingExempt: false } });
      if (p.table === 'Payment') await tx.payment.update({ where: { id: p.id }, data: { status: 'withdrawn' } });
      continue;
    }
    await tx.$executeRaw(Prisma.sql`DELETE FROM ${table(p.table)} WHERE ${keyColumn(p.table)} = ${p.id} AND "teacherId" = ${teacherId}`);
  }
  const reversals: string[] = [];
  for (const p of retainedEntries) {
    const row = p.after!;
    let delta = -Number(row.lessonDelta);
    if (!Number.isSafeInteger(delta)) throw new Error('课时流水无法撤回');
    while (delta !== 0) {
      const part = Math.max(-2147483648, Math.min(2147483647, delta));
      const entry = await tx.lessonLedgerEntry.create({ data: {
        teacherId, studentId: String(row.studentId), lessonId: typeof row.lessonId === 'string' ? row.lessonId : null,
        entryType: row.entryType === 'attendance_deduction' ? 'attendance_reversal'
          : row.entryType === 'attendance_reversal' ? 'attendance_deduction' : 'manual_adjustment',
        lessonDelta: part, reasonCiphertext: encryptFieldValue(cipher, `撤回流水 ${p.id}`),
      } });
      reversals.push(entry.id);
      delta -= part;
    }
  }
  // Check cascades and every restored byte; no partial undo can commit.
  const restored = await captureBusiness(tx, teacherId);
  const expected = structuredClone(current);
  for (const p of patch) {
    if (!p.before && retained(p)) {
      if (p.table === 'Lesson') expected[p.table] = expected[p.table].map(r => r.id === p.id ? { ...r, status: 'pending', billingExempt: false, updatedAtTs: restored[p.table].find(x => x.id === p.id)?.updatedAtTs } : r);
      if (p.table === 'Payment') expected[p.table] = expected[p.table].map(r => r.id === p.id ? { ...r, status: 'withdrawn', updatedAtTs: restored[p.table].find(x => x.id === p.id)?.updatedAtTs } : r);
      continue;
    }
    expected[p.table] = [...(expected[p.table] ?? []).filter(r => (r.id ?? r.teacherId) !== p.id), ...(p.before ? [p.before] : [])];
  }
  expected.LessonLedgerEntry.push(...restored.LessonLedgerEntry.filter(r => reversals.includes(r.id)));
  if (diffBusiness(expected, restored).length) throw new Error('撤回影响了后续关联数据，未执行撤回');
  const clock = await createDatabaseTrustedClock(tx).now();
  if (!clock.ok) throw new Error('数据库可信时间不可用');
  await tx.aiWriteReceipt.update({ where: { id: receipt.id }, data: { undoneAtTs: clock.value } });
  return { writeId: receipt.id, saved: true, summary: '已撤回该次写入，数据已恢复到写入前', executionSource: 'agent-autosave' };
}
