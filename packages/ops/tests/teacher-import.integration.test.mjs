import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { main as exportReadable } from '../scripts/export-teacher-readable.mjs';
import { inspectImport, restoreImport, targetImportState, readImportZip } from '../lib/teacher-import.mjs';
import { decryptReadableText, decryptReadableJson, decryptReadableMedia, loadReadableKeys } from '../lib/teacher-export-readable.mjs';
import { createStoreOnlyZip } from '../lib/zip-writer.mjs';

if (!process.env.TEACHER_PLATFORM_ISOLATED_TEST_HARNESS?.startsWith('teacher-platform-pg17:')) throw new Error('Synthetic PostgreSQL harness required');

test('readable ZIP restores core records and media into another owner; repeat is idempotent; conflicts and corruption fail closed', async () => {
  const prisma = new PrismaClient(); const root = await mkdtemp(join(tmpdir(), 'teacher-import-'));
  const source = `imp_source_${randomUUID().replaceAll('-', '')}`; const target = `imp_target_${randomUUID().replaceAll('-', '')}`;
  const previous = { STORAGE_LOCAL_ROOT: process.env.STORAGE_LOCAL_ROOT, MEDIA_ENCRYPTION_KEY: process.env.MEDIA_ENCRYPTION_KEY };
  process.env.STORAGE_LOCAL_ROOT = join(root, 'media'); process.env.MEDIA_ENCRYPTION_KEY = '12'.repeat(32);
  try {
    for (const id of [source, target,`${target}_legacy`,`${target}_rollback`]) await prisma.teacherRegistry.create({ data: { id, email: `${id}@example.invalid`, displayName: '合成测试', passwordHash: 'not-real', databaseName: 'teacher_platform' } });
    const student = await prisma.student.create({ data: { teacherId: source, name: '合成学生', grade: '初一', unitPriceCents: 55000 } });
    const payment = await prisma.payment.create({ data: { teacherId: source, studentId: student.id, amount: 500, amountCents: 50000, lessonCount: 5, paidAtTs: new Date(), note: '合成备注' } });
    await prisma.student.update({ where: { id: student.id }, data: { stageGoal: student.id } });
    await prisma.lessonLedgerAdjustmentConfirmation.create({ data: { teacherId: source, studentId: student.id, entryType: 'gift', lessonDelta: 1, reasonCiphertext: '合成待确认', clientRequestId: randomUUID() } });
    const schedule = await prisma.schedule.create({ data: { teacherId: source, studentId: student.id, title: '合成排期', type: 'lesson', scheduledStartTs: new Date(), scheduledEndTs: new Date(Date.now() + 3600000) } });
    const lesson = await prisma.lesson.create({ data: { teacherId: source, studentId: student.id, scheduleId: schedule.id, dateTs: new Date(), status: 'attended' } });
    await prisma.student.update({ where: { id: student.id }, data: { unitPriceCents: 60000 } });
    await prisma.lessonStatusCorrectionConfirmation.create({ data: { teacherId: source, studentId: student.id, lessonId: lesson.id, fromStatus: 'attended', toStatus: 'absent', reasonCiphertext: '合成修正', clientRequestId: randomUUID(), expectedLessonUpdatedAtTs: lesson.updatedAtTs } });
    const conversation = await prisma.conversation.create({ data: { teacherId: source } });
    for (const status of ['succeeded', 'running']) await prisma.taskRuntime.create({ data: { teacherId: source, conversationId: conversation.id, status, dshSessionRef: randomUUID(), leaseToken: 'synthetic-lease', leaseExpiresAtTs: new Date(Date.now() + 60000) } });
    await prisma.lessonLedgerEntry.create({ data: { teacherId: source, studentId: student.id, entryType: 'payment', lessonDelta: 5, amount: 500, paymentId: payment.id, reasonCiphertext: '合成课时' } });
    const content = Buffer.from('合成图片数据'); const mediaKey = `media/${source}/synthetic/original`;
    await mkdir(join(process.env.STORAGE_LOCAL_ROOT, `media/${source}/synthetic`), { recursive: true });
    await writeFile(join(process.env.STORAGE_LOCAL_ROOT, mediaKey), content);
    await prisma.mediaAsset.create({ data: { teacherId: source, mediaType: 'image', mimeType: 'image/png', sizeBytes: content.length, sha256: createHash('sha256').update(content).digest('hex'), originalPath: mediaKey } });
    const out = join(root, 'export'); await exportReadable(['--teacher-id', source, '--out', out, '--zip']);
    const bytes = await readFile(`${out}.zip`); const bundle = await inspectImport(bytes);
    assert.equal(bundle.summary.students, 1); assert.equal(bundle.summary.payments, 1);
    assert.equal(await targetImportState(prisma, target, bundle.digest), 'empty');
    const restored = await restoreImport(prisma, target, bundle); assert.equal(restored.alreadyImported, false);
    const students = await prisma.student.findMany({ where: { teacherId: target } }); assert.equal(students.length, 1); assert.notEqual(students[0].id, student.id);
    assert.equal(students[0].stageGoal, student.id, 'prose matching an identifier is preserved');
    assert.equal(students[0].unitPriceCents, 60000);
    const restoredLesson = await prisma.lesson.findFirst({ where: { teacherId: target } });
    assert.equal(restoredLesson.lessonFeeCents, 55000, 'restore preserves frozen fee instead of current student price');
    assert.equal(restoredLesson.feeSnapshotAtTs.toISOString(), lesson.feeSnapshotAtTs.toISOString());
    const legacy = { ...bundle, tables: structuredClone(bundle.tables) };
    for (const row of legacy.tables.Lesson) { delete row.lessonFeeCents; delete row.feeSnapshotAtTs; }
    await restoreImport(prisma, `${target}_legacy`, legacy);
    const legacyLesson = await prisma.lesson.findFirst({ where: { teacherId: `${target}_legacy` } });
    assert.equal(legacyLesson.lessonFeeCents, null, 'old exports cannot invent historical prices');
    assert.ok(legacyLesson.feeSnapshotAtTs);

    assert.equal((await prisma.lessonLedgerAdjustmentConfirmation.findFirst({ where: { teacherId: target } })).status, 'expired');
    assert.equal((await prisma.lessonStatusCorrectionConfirmation.findFirst({ where: { teacherId: target } })).status, 'expired');
    const tasks = await prisma.taskRuntime.findMany({ where: { teacherId: target } });
    assert.deepEqual(tasks.map(t => t.status).sort(), ['cancelled', 'succeeded']);
    assert.ok(tasks.every(t => t.leaseToken === null && t.leaseExpiresAtTs === null && t.dshSessionRef === null));
    const restoredPayment = await prisma.payment.findFirst({ where: { teacherId: target } }); assert.equal(restoredPayment.studentId, students[0].id);
    assert.equal(decryptReadableText(restoredPayment.note, loadReadableKeys().field), '合成备注');
    assert.match(restoredPayment.note, /^enc:v1:/);
    const ledger = await prisma.lessonLedgerEntry.findFirst({ where: { teacherId: target } }); assert.equal(ledger.paymentId, restoredPayment.id); assert.equal(Number(ledger.lessonDelta), 5);
    const asset = await prisma.mediaAsset.findFirst({ where: { teacherId: target } });
    assert.ok(asset.originalPath.startsWith(`media/${target}/`));
    assert.deepEqual(decryptReadableMedia(await readFile(join(process.env.STORAGE_LOCAL_ROOT, asset.originalPath)), asset, loadReadableKeys()), content);
    assert.equal((await restoreImport(prisma, target, bundle)).alreadyImported, true);
    assert.equal(await prisma.payment.count({ where: { teacherId: target } }), 1);
    await assert.rejects(restoreImport(prisma, source, bundle), /已有业务记录/);
    const broken = Buffer.from(bytes); const index = broken.indexOf(Buffer.from('合成学生')); broken[index] ^= 1;
    await assert.rejects(inspectImport(broken), /校验失败/);
    const duplicateZip = join(root, 'duplicate.zip');
    await createStoreOnlyZip({ outputPath: duplicateZip, entries: [{ name: 'x', data: Buffer.from('a') }, { name: 'x', data: Buffer.from('b') }] });
    await assert.rejects(inspectImport(await readFile(duplicateZip)), /重复文件/);
    const rollbackOwner = `${target}_rollback`;
    const invalid = { ...bundle, tables: structuredClone(bundle.tables) }; invalid.tables.Payment[0].amount = 'invalid-number';
    await assert.rejects(restoreImport(prisma, rollbackOwner, invalid));
    assert.equal(await prisma.student.count({ where: { teacherId: rollbackOwner } }), 0);
    assert.equal(await prisma.webMutationReceipt.count({ where: { teacherId: rollbackOwner } }), 0);
    const remaining = await readdir(join(process.env.STORAGE_LOCAL_ROOT, 'media', rollbackOwner), { recursive: true });
    assert.equal(remaining.some(name => name.endsWith('original')), false, 'failed transaction removes encrypted originals');
  } finally {
    for (const delegate of ['lessonLedgerEntry', 'lessonLedgerAdjustmentConfirmation', 'lessonStatusCorrectionConfirmation', 'payment', 'lesson', 'schedule', 'student', 'taskRuntime', 'conversation', 'mediaAsset', 'webMutationReceipt']) await prisma[delegate].deleteMany({ where: { teacherId: { in: [source, target, `${target}_rollback`, `${target}_legacy`] } } });
    await prisma.teacherRegistry.deleteMany({ where: { id: { in: [source, target,`${target}_legacy`,`${target}_rollback`] } } });
    await prisma.$disconnect();
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await rm(root, { recursive: true, force: true });
  }
});

test('pre-I2 complete ordinary exam backups restore with exactly all five absent I2 tables; partial/missing tables reject',async()=> {
  const db=new PrismaClient(),root=await mkdtemp(join(tmpdir(),'legacy-pre-i2-'));
  const owners=[`legacy_source_${randomUUID().replaceAll('-','')}`,`legacy_target_${randomUUID().replaceAll('-','')}`];
  try {
    for(const id of owners)await db.teacherRegistry.create({data:{id,email:`${id}@example.invalid`,displayName:'Legacy synthetic',passwordHash:'synthetic',databaseName:'teacher_platform'}});
    await db.teachingContentDocument.create({data:{teacherId:owners[0],kind:'exam',payloadCiphertext:JSON.stringify({title:'ordinary historical exam',questions:[{id:'legacy-q1',fullScore:5}]})}});
    const out=join(root,'export');await exportReadable(['--teacher-id',owners[0],'--out',out,'--zip']);
    const original=await readImportZip(await readFile(`${out}.zip`));
    async function archive(name,mutate) {
      const entries=new Map(original),manifest=JSON.parse(entries.get('manifest.json'));
      mutate(entries,manifest);entries.set('manifest.json',Buffer.from(JSON.stringify(manifest)));
      const path=join(root,name);await createStoreOnlyZip({outputPath:path,entries:[...entries].map(([name,data])=>({name,data})),exclusive:true});return readFile(path);
    }
    const bytes=await archive('legacy.zip',(entries,manifest)=>{for(const item of manifest.tables.filter(item=>item.table.startsWith('I2Assessment')))entries.delete(item.file);manifest.tables=manifest.tables.filter(item=>!item.table.startsWith('I2Assessment'));});
    const bundle=await inspectImport(bytes);assert.equal(bundle.tables.I2AssessmentPackage.length,0);
    await restoreImport(db,owners[1],bundle);
    const restored=await db.teachingContentDocument.findFirstOrThrow({where:{teacherId:owners[1]}});
    assert.equal(decryptReadableJson(restored.payloadCiphertext,loadReadableKeys().field).title,'ordinary historical exam');
    await db.teachingContentDocument.update({where:{id:restored.id},data:{version:2}});
    const partial=await archive('partial.zip',(entries,manifest)=>{const item=manifest.tables.find(item=>item.table==='I2AssessmentPackage');entries.delete(item.file);manifest.tables=manifest.tables.filter(item=>item!==item);});
    await assert.rejects(()=>inspectImport(partial),/表清单不完整/);
    const missing=await archive('missing.zip',(entries,manifest)=>entries.delete(manifest.tables.find(item=>item.table==='I2AssessmentPackage').file));
    await assert.rejects(()=>inspectImport(missing),/业务记录校验失败/);
  } finally {
    await db.teachingContentDocument.deleteMany({where:{teacherId:{in:owners}}});await db.webMutationReceipt.deleteMany({where:{teacherId:{in:owners}}});await db.teacherRegistry.deleteMany({where:{id:{in:owners}}});await db.$disconnect();await rm(root,{recursive:true,force:true});
  }
});
