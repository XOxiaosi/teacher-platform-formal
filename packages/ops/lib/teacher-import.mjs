/** Desktop readable-export recovery. ZIP reader: yauzl 3.3.0 (MIT),
 * https://github.com/thejoshwolfe/yauzl . Lazy entries, strict names and bounded sizes.
 * Account credentials, channels, billing telemetry and live execution are never restored. */
import yauzl from 'yauzl';
import { createHash, createCipheriv, randomBytes, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { resolve } from 'node:path';
import { EXPORT_POLICY, TEACHER_DB_TABLES, BUSINESS_TABLES, validateExportPolicy, assertExportTeacherId } from './teacher-export-policy.mjs';
import { READABLE_TEXT_FIELDS, READABLE_JSON_FIELDS, loadReadableKeys, readableRow, decryptReadableMediaPart } from './teacher-export-readable.mjs';
import { assertOwnedMediaKey, mediaSourceKeys } from './teacher-export-media.mjs';
import { createStorageBackendFromEnv } from './storage-backend.mjs';
import { resolveMediaRoot } from '../scripts/export-teacher-data.mjs';
import { assertI2ImportDependencies, restoredI2AccessState } from './restore-i2.mjs';
import { validateI2Import } from './validate-i2-import.mjs';
import { MAX_TRANSFER_BYTES } from './transfer-limits.mjs';

// A legal 256 MiB I2 JSON package expands to roughly 342 MiB when field
// encrypted/base64 encoded, in addition to its frozen document and receipts.
export const MAX_IMPORT_BYTES = MAX_TRANSFER_BYTES;
const MAX_BYTES = MAX_IMPORT_BYTES;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const fail = message => { throw new Error(message); };
const ident = name => `"${name}"`;
const models = new Map(Prisma.dmmf.datamodel.models.map(m => [m.name, m]));

export async function readImportZip(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_BYTES) fail('数据包不能超过 1 GiB');
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(bytes, { lazyEntries: true, strictFileNames: true, validateEntrySizes: true }, (error, zip) => {
      if (error) return reject(new Error('无法读取 ZIP 数据包'));
      const entries = new Map(); let total = 0;
      const abort = error => { zip.close(); reject(error); };
      zip.on('error', abort);
      zip.on('entry', entry => {
        const name = entry.fileName;
        if (entries.size >= 10000 || entries.has(name) || /[\\\x00-\x1f:]/.test(name) || name.split('/').some(p => !p || p === '..' || p === '.') || entry.isEncrypted()
          || (total += entry.uncompressedSize) > MAX_BYTES) return abort(new Error('数据包路径、重复文件或大小无效'));
        zip.openReadStream(entry, (error, stream) => {
          if (error) return abort(error);
          const chunks = []; let actual = 0;
          stream.on('error', abort);
          stream.on('data', chunk => { actual += chunk.length; if (actual > entry.uncompressedSize || actual > MAX_BYTES) { stream.destroy(); abort(new Error('数据包解压大小无效')); } else chunks.push(chunk); });
          stream.on('end', () => { entries.set(name, Buffer.concat(chunks)); zip.readEntry(); });
        });
      });
      zip.on('end', () => resolve(entries)); zip.readEntry();
    });
  });
}

export async function inspectImport(bytes, { sourceEnvironment = process.env, authorizeStored } = {}) {
  validateExportPolicy();
  const entries = await readImportZip(bytes);
  const parse = name => { if (!entries.has(name)) fail(`数据包缺少 ${name}`); return JSON.parse(entries.get(name).toString('utf8')); };
  const manifest = parse('manifest.json');
  const stored = manifest.version === '1.1' && manifest.representation === 'stored_encoding';
  if (!stored && (manifest.version !== '1.2' || manifest.representation !== 'readable' || manifest.complete !== true || manifest.scope !== 'records_and_media')) fail('仅支持本平台完整数据包（加密1.1或可读1.2版）；请重新导出');
  assertExportTeacherId(manifest.teacherId);
  if (hash(entries.get('account.json') ?? '') !== manifest.accountSha256) fail('账号摘要校验失败');
  const account = parse('account.json');
  if (account.id !== manifest.teacherId) fail('数据包归属不一致');
  const bundleDigest=hash(bytes);
  if(stored&&authorizeStored&&await authorizeStored({sourceTeacherId:manifest.teacherId,bundleDigest})!==true) fail('加密备份来源与目标授权不匹配，未执行解密');
  const sourceKeys = stored ? loadReadableKeys(sourceEnvironment) : null;
  const i2Tables=['I2AssessmentPackage','I2AssessmentAttempt','I2AssessmentOperation','I2AssessmentTransport','I2AssessmentRevocation'];
  const legacy=Array.isArray(manifest.tables)&&manifest.tables.length===BUSINESS_TABLES.length-i2Tables.length&&manifest.tables.every(item=>!i2Tables.includes(item.table));
  if (!Array.isArray(manifest.tables) || (!legacy&&manifest.tables.length !== BUSINESS_TABLES.length) || !Array.isArray(manifest.media)) fail('表清单不完整');
  const tables = {}; const allowed = new Set(['manifest.json', 'account.json']); let totalRows = 0;
  for (const item of manifest.tables) {
    if (!BUSINESS_TABLES.includes(item.table) || Object.hasOwn(tables, item.table) || item.file !== `tables/${item.table.toLowerCase()}.jsonl`) fail('表清单无效');
    const content = entries.get(item.file); if (!content || hash(content) !== item.sha256) fail('业务记录校验失败');
    const rows = content.toString('utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
    if (rows.length !== item.rows || (totalRows += rows.length) > 100000) fail('记录数量无效');
    const ids = new Set();
    for (const row of rows) {
      if (!row || row.teacherId !== manifest.teacherId || Object.keys(row).some(k => !EXPORT_POLICY[item.table].fields.includes(k))) fail('记录身份或字段无效');
      const id = row.id ?? row.teacherId; if (ids.has(id)) fail('数据包存在重复记录'); ids.add(id);
      if(!stored) for(const field of [...(READABLE_TEXT_FIELDS[item.table]??[]),...(READABLE_JSON_FIELDS[item.table]??[])]) {
        const value=row[field];
        if(typeof value==='string'&&/^(?:enc:v1:|v1:)/.test(value)) fail('可读数据包仍含字段密文，请使用受控加密备份恢复');
      }
    }
    tables[item.table] = stored ? rows.map(row => readableRow(item.table,row,sourceKeys)) : rows; allowed.add(item.file);
  }
  if(legacy) for(const table of i2Tables) tables[table]=[];
  if(!stored&&i2Tables.some(table=>(tables[table]??[]).length)) fail('I2资料仅支持经过认证的加密完整备份恢复，不接受可读包');
  for (const media of manifest.media) {
    if (media.status === 'deleted') continue;
    assertOwnedMediaKey(media.path, manifest.teacherId);
    const content = entries.get(media.path);
    if (!content || hash(content) !== media.sha256 || content.length !== media.sizeBytes || allowed.has(media.path)) fail('媒体原件校验失败');
    if(!stored&&content.subarray(0,8).equals(Buffer.from('TPMEDENC')))fail('可读数据包仍含加密媒体，请使用受控加密备份恢复');
    allowed.add(media.path);
  }
  const mediaByPath = new Map(manifest.media.filter(item => item.path).map(item => [item.path, item]));
  const restoredMedia = new Map();
  for (const row of tables.MediaAsset) {
    if (row.orphanStatus === 'redacted' || ['deleted', 'deleting'].includes(row.originalRetentionStatus)) continue;
    if (stored) {
      const paths = mediaSourceKeys(row,manifest.teacherId);
      if (paths.some(path => !mediaByPath.has(path))) fail('加密备份缺少媒体依赖');
      const original = Buffer.concat(paths.map(path => decryptReadableMediaPart(entries.get(path),row,sourceKeys)));
      if (hash(original)!==row.sha256 || original.length!==Number(row.sizeBytes)) fail('媒体原件摘要或大小无效');
      restoredMedia.set(row.originalPath,original); continue;
    }
    const media = mediaByPath.get(row.originalPath);
    if (!media || media.sha256 !== row.sha256 || Number(row.sizeBytes) !== media.sizeBytes) fail('媒体记录与原件不匹配');
  }
  // Reject references outside the package before any ID mapping or database work.
  const foreignIndexes = new Map();
  for (const table of TEACHER_DB_TABLES) for (const row of tables[table]) {
    if (table !== 'TeacherWorkspacePreference' && (typeof row.id !== 'string' || !row.id)) fail('记录编号无效');
    for (const relation of models.get(table).fields.filter(f => f.kind === 'object' && f.relationFromFields?.length)) {
      for (let i = 0; i < relation.relationFromFields.length; i++) {
        const value = row[relation.relationFromFields[i]];
        const key = `${relation.type}:${relation.relationToFields[i]}`;
        if (!foreignIndexes.has(key)) foreignIndexes.set(key, new Set((tables[relation.type] ?? []).map(parent => parent[relation.relationToFields[i]])));
        if (value != null && !foreignIndexes.get(key).has(value)) fail('数据包存在缺失或跨账号的关联记录');
      }
    }
  }
  assertI2ImportDependencies(tables);
  await validateI2Import(tables,sourceEnvironment);
  if ([...entries.keys()].some(name => !allowed.has(name))) fail('数据包包含未声明文件');
  // Decrypted material remains in memory for the restore transaction. Stored
  // backups never produce a readable ZIP or plaintext file on disk.
  for (const [path,content] of restoredMedia) entries.set(path,content);
  return { manifest, tables, entries, digest: bundleDigest, storageRepresentation:manifest.representation, summary: { exportedAt: manifest.exportedAt, students: tables.Student.length,
    schedules: tables.Schedule.length, payments: tables.Payment.length, lessons: tables.Lesson.length,
    records: tables.StudentRecord.length, feedback: tables.ParentFeedback.length, media: tables.MediaAsset.length,
    totalRows: TEACHER_DB_TABLES.reduce((n, table) => n + tables[table].length, 0) } };
}

function encrypt(value, key) {
  const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return `enc:v1:${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${data.toString('base64')}`;
}
function encryptMedia(value, key) {
  if (!key) fail('媒体加密密钥未配置，导入未执行');
  const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(value), cipher.final()]);
  return Buffer.concat([Buffer.from('TPMEDENC'), Buffer.from([1]), iv, cipher.getAuthTag(), data]);
}

export async function assertTargetDatabase(prisma,teacherId,{registryClient}={}) {
  const actual=(await prisma.$queryRawUnsafe('SELECT current_database() AS name'))[0]?.name;
  if(!registryClient&&actual!=='teacher_platform')fail('跨库恢复必须显式提供当前共享身份库');
  const registry=registryClient??prisma;
  if((await registry.$queryRawUnsafe('SELECT current_database() AS name'))[0]?.name!=='teacher_platform')fail('恢复身份权威必须是当前共享身份库');
  const account=await registry.teacherRegistry.findFirst({where:{id:teacherId,status:{in:['active','disabled']}},select:{databaseName:true}});
  if(!account)fail('恢复目标教师身份不存在或已注销');
  if(actual!==account.databaseName)fail('恢复目标数据库与教师注册身份不一致，未写入资料');
  return account;
}
export async function targetImportState(prisma, teacherId, digest, options={}) {
  await assertTargetDatabase(prisma,teacherId,options);
  const receipt = await prisma.webMutationReceipt.findUnique({ where: { teacherId_clientRequestId: { teacherId, clientRequestId: `privacy-import:${digest}` } } });
  if (receipt) return 'imported';
  for (const table of TEACHER_DB_TABLES) {
    if (table === 'TeacherWorkspacePreference') continue;
    const found = await prisma.$queryRawUnsafe(`SELECT 1 FROM ${ident(table)} WHERE "teacherId"=$1 LIMIT 1`, teacherId);
    if (found.length) return 'not_empty';
  }
  return 'empty';
}

/** Strict empty-target migration; all DB inserts and receipt share one transaction.
 * Media uses fresh paths and is removed on transaction failure. */
export async function restoreImport(prisma, teacherId, bundle, env = process.env, { registryClient, authorizeRestore } = {}) {
  assertExportTeacherId(teacherId);
  const representation=bundle.manifest.representation;
  if(!['stored_encoding','readable'].includes(representation)||(bundle.storageRepresentation!==undefined&&bundle.storageRepresentation!==representation))fail('恢复数据包表示类型无效');
  const authorization={sourceTeacherId:bundle.manifest.teacherId,targetTeacherId:teacherId,bundleDigest:bundle.digest,representation};
  const requireAuthorization=async()=>{if(authorizeRestore&&await authorizeRestore(authorization)!==true) fail('恢复来源、目标或固定备份授权已失效');};
  await requireAuthorization();
  await assertTargetDatabase(prisma,teacherId,{registryClient});
  assertI2ImportDependencies(bundle.tables);
  await validateI2Import(bundle.tables,env);
  const keys = loadReadableKeys(env);
  if ((env.STORAGE_BACKEND ?? 'local') !== 'local') fail('当前导入仅支持电脑端本地存储');
  const registry=registryClient??prisma;
  const hasI2=['I2AssessmentPackage','I2AssessmentAttempt','I2AssessmentOperation','I2AssessmentTransport','I2AssessmentRevocation'].some(table=>(bundle.tables[table]??[]).length);
  const needsAuthority=hasI2||!!authorizeRestore;
  async function executeRestore(authority) {
  let revoked = bundle.tables.I2AssessmentRevocation ?? [];
  async function refreshAuthority() {
  await assertTargetDatabase(prisma,teacherId,{registryClient:authority});
  if (needsAuthority) {
    const current=await authority.$queryRawUnsafe('SELECT current_database() AS name');
    if(current[0]?.name!=='teacher_platform') fail('I2恢复必须提供当前共享身份库，不能将租户库当作身份权威');
    const liveSource=await authority.teacherRegistry.findFirst({where:{id:bundle.manifest.teacherId,status:{in:['active','disabled']}}});
    if(!liveSource) fail('I2来源教师已注销或当前身份不可核验，禁止从旧备份恢复');
    if(!await authority.teacherRegistry.findFirst({where:{id:teacherId,status:{in:['active','disabled']}}})) fail('I2恢复目标教师身份不存在或已注销');
    const currentRevocations=await authority.i2AssessmentRevocation.findMany({where:{teacherId:bundle.manifest.teacherId}});
    revoked=[...new Map([...revoked,...currentRevocations].map(row=>[`${row.publicationKey}:${row.identityFingerprint}`,row])).values()];
  }
  if (revoked.length) {
    // Observed revocation is independent durable evidence. It survives a later
    // business restore failure and is never removed as rollback cleanup.
    for(const row of revoked) await registry.i2AssessmentRevocation.upsert({where:{teacherId_publicationKey_identityFingerprint:{teacherId,publicationKey:row.publicationKey,identityFingerprint:row.identityFingerprint}},
      create:{teacherId,publicationKey:row.publicationKey,identityFingerprint:row.identityFingerprint,observedAtTs:row.observedAtTs},update:{}});
  }
  }
  if (hasI2&&await targetImportState(prisma,teacherId,bundle.digest,{registryClient:authority})==='not_empty') fail('当前工作台已有业务记录，请使用新的空账号恢复；不会覆盖或合并已有资料');
  await refreshAuthority();
  const storage = createStorageBackendFromEnv(env, env.MEDIA_STORAGE_ROOT ? resolve(env.MEDIA_STORAGE_ROOT) : resolveMediaRoot());
  const written = []; const mediaPaths = new Map();
  try {
    return await prisma.$transaction(async tx => {
      // Lock every affected table in deterministic order, including against ordinary writes.
      await tx.$executeRawUnsafe(`LOCK TABLE ${[...TEACHER_DB_TABLES].sort().map(ident).join(',')} IN SHARE ROW EXCLUSIVE MODE`);
      const state = await targetImportState(tx, teacherId, bundle.digest,{registryClient:authority});
      if (state === 'imported') {await requireAuthorization();return { ...bundle.summary, alreadyImported: true };}
      if (state !== 'empty') fail('当前工作台已有业务记录，请使用新的空账号恢复；不会覆盖或合并已有资料');
      for (const row of bundle.tables.MediaAsset) {
        if (row.orphanStatus === 'redacted' || ['deleted', 'deleting'].includes(row.originalRetentionStatus)) continue;
        const key = `media/${teacherId}/${randomUUID()}/original`;
        written.push(key); await storage.put(key, encryptMedia(bundle.entries.get(row.originalPath), keys.media));
        mediaPaths.set(row.id, key);
      }
      const idMap = new Map(); const candidates = new Map();
      const pathMap = new Map(bundle.tables.MediaAsset.filter(row => mediaPaths.has(row.id)).map(row => [row.originalPath, mediaPaths.get(row.id)]));
      for (const table of TEACHER_DB_TABLES) for (const row of bundle.tables[table]) if (row.id) {
        const id = `imp_${hash(`${teacherId}:${bundle.digest}:${table}:${row.id}`).slice(0, 32)}`;
        idMap.set(`${table}:${row.id}`, id); candidates.set(row.id, [...(candidates.get(row.id) ?? []), id]);
      }
      const reference = (value, key) => {
        if (['teacherId','platformTeacherId'].includes(key) && value === bundle.manifest.teacherId) return teacherId;
        const matches = candidates.get(value); if (!matches) return value;
        if (matches.length !== 1) fail('数据包包含无法区分的历史引用编号');
        return matches[0];
      };
      // Only identifier fields in structured payloads are remapped; never rewrite prose.
      const remapJson = (value, key = '') => typeof value === 'string' ? (/^(id|.*Id|.*Ids)$/.test(key) ? reference(value, key) : value)
        : Array.isArray(value) ? value.map(v => remapJson(v, key))
          : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, remapJson(v, k)])) : value;
      const remapI2Result = value => {
        if(!value||typeof value!=='object'||Array.isArray(value)) return value;
        // Issued receipts remain historical facts. Only the separate local
        // document projection is portable; the migration receipt records both.
        return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,key==='document'?remapJson(item):item]));
      };
      const pending = new Map(); const deferred = [];
      for (const table of TEACHER_DB_TABLES) {
        const model = models.get(table); const fields = new Map(model.fields.map(f => [f.name, f]));
        const rows = bundle.tables[table].map(source => {
          const row = { ...source, teacherId };
          // Old exports have no price snapshot: preserve unknown historic fees.
          if (table === 'Lesson' && ['attended', 'absent'].includes(row.status) && !row.feeSnapshotAtTs) {
            row.lessonFeeCents = row.lessonFeeCents ?? null;
            row.feeSnapshotAtTs = row.createdAtTs;
          }
          if (row.id) row.id = idMap.get(`${table}:${source.id}`);
          const mappedFields = new Set(['id', 'teacherId']);
          for (const relation of model.fields.filter(f => f.kind === 'object' && f.relationFromFields?.length)) {
            for (const name of relation.relationFromFields) { if (row[name] != null) row[name] = idMap.get(`${relation.type}:${row[name]}`); mappedFields.add(name); }
          }
          for (const [name, value] of Object.entries(row)) {
            if (mappedFields.has(name)) continue;
            // Canonical producer material and the receive fact are immutable;
            // identifier-shaped strings inside them belong to the producer.
            if (table === 'I2AssessmentPackage' && ['packageCiphertext','envelopeCiphertext','receiveReceiptCiphertext','registrationReceiptCiphertext'].includes(name)) continue;
            if (table === 'I2AssessmentAttempt' && name==='receiptCiphertext') continue;
            if (table === 'I2AssessmentOperation' && name==='resultCiphertext') {row[name]=remapI2Result(value);continue;}
            if (table === 'WebMutationReceipt' && name==='ciphertext' && value?.restoration) continue;
            if (name === 'audioFileRef') { row[name] = pathMap.get(value) ?? reference(value, 'mediaAssetId'); continue; }
            if (fields.get(name)?.type === 'Json' || (READABLE_JSON_FIELDS[table] ?? []).includes(name)) row[name] = remapJson(value);
            else if (/Id$|Ids$/.test(name) && !['clientRequestId', 'eventKey'].includes(name)) row[name] = Array.isArray(value) ? value.map(v => reference(v, name)) : reference(value, name);
          }
          for (const field of READABLE_TEXT_FIELDS[table] ?? []) if (row[field] != null) row[field] = encrypt(row[field], keys.field);
          for (const field of READABLE_JSON_FIELDS[table] ?? []) if (row[field] != null) row[field] = encrypt(JSON.stringify(row[field]), keys.field);
          if (table === 'MediaAsset') { row.chunkPaths = []; row.originalPath = mediaPaths.get(source.id) ?? `media/${teacherId}/${randomUUID()}/deleted`; row.encryptionVersion = mediaPaths.has(source.id) ? 'aes-256-gcm' : row.encryptionVersion; }
          if (table === 'PendingAction' && row.status === 'pending') row.status = 'cancelled';
          if (table === 'I2AssessmentPackage') row.accessState = restoredI2AccessState(source,{...bundle.tables,I2AssessmentRevocation:revoked});
          if (['LessonLedgerAdjustmentConfirmation', 'LessonStatusCorrectionConfirmation'].includes(table) && row.status === 'pending') row.status = 'expired';
          if (table === 'TaskRuntime') { if (!['completed', 'succeeded', 'failed', 'cancelled'].includes(row.status)) row.status = 'cancelled'; row.dshSessionRef = null; row.dshCheckpoint = null; row.leaseExpiresAtTs = null; }
          if (table === 'AgentExecution' && !['succeeded', 'failed', 'cancelled'].includes(row.status)) row.status = 'failed';
          if (table === 'PushRecord' && row.status === 'pending') row.status = 'cancelled';
          if (table === 'CaptureTask' && row.status !== 'succeeded') { row.status = 'failed'; row.retryable = false; }
          if (table === 'CaptureDeletionReceipt' && row.status !== 'completed') { row.status = 'failed'; row.retryable = false; row.claimExpiresAtTs = null; }
          if (table === 'FeedbackDraftTask' && ['pending', 'queued', 'running', 'generating'].includes(row.status)) { row.status = 'failed'; row.retryable = false; }
          for (const relation of model.fields.filter(f => f.kind === 'object' && f.relationFromFields?.length)) {
            for (const name of relation.relationFromFields) if (!fields.get(name).isRequired && row[name] != null) { deferred.push({ table, id: row.id, name, value: row[name] }); row[name] = null; }
          }
          return row;
        });
        pending.set(table, rows);
      }
      const inserted = new Set();
      while (pending.size) {
        let progress = false;
        for (const [table, rows] of pending) {
          const model = models.get(table);
          const requiredParents = model.fields.filter(f => f.kind === 'object' && f.relationFromFields?.some(n => model.fields.find(x => x.name === n).isRequired)).map(f => f.type);
          if (table === 'I2AssessmentPackage') requiredParents.push('TeachingContentDocument','TeachingContentVersion');
          if (['I2AssessmentAttempt','I2AssessmentOperation'].includes(table)) requiredParents.push('I2AssessmentPackage');
          if (rows.length && requiredParents.some(name => pending.has(name))) continue;
          if (table === 'TeacherWorkspacePreference') await tx.teacherWorkspacePreference.deleteMany({ where: { teacherId } });
          for (const row of rows) {
            const columns = Object.keys(row);
            await tx.$executeRawUnsafe(`INSERT INTO ${ident(table)} (${columns.map(ident).join(',')}) SELECT ${columns.map(ident).join(',')} FROM jsonb_populate_record(NULL::${ident(table)}, $1::jsonb)`, JSON.stringify(row));
          }
          pending.delete(table); inserted.add(table); progress = true;
        }
        if (!progress) fail('数据包存在无法恢复的关系循环');
      }
      for (const item of deferred) await tx.$executeRawUnsafe(`UPDATE ${ident(item.table)} SET ${ident(item.name)}=$1 WHERE "id"=$2 AND "teacherId"=$3`, item.value, item.id, teacherId);
      await requireAuthorization();
      await refreshAuthority();
      for(const row of bundle.tables.I2AssessmentPackage??[]) await tx.i2AssessmentPackage.update({where:{id:idMap.get(`I2AssessmentPackage:${row.id}`)},data:{accessState:restoredI2AccessState(row,{...bundle.tables,I2AssessmentRevocation:revoked})}});
      const restoration = { sourceTeacherId: bundle.manifest.teacherId, targetTeacherId: teacherId, sourceDigest: bundle.digest, sourceRevocations: revoked,
        i2Mappings: (bundle.tables.I2AssessmentPackage ?? []).map(row => ({ sourcePackageId: row.id, packageId: idMap.get(`I2AssessmentPackage:${row.id}`),
          sourceExamId: row.examId, examId: row.examId == null ? null : idMap.get(`TeachingContentDocument:${row.examId}`),
          documentVersion: row.documentVersion, originalRegistrationReceipt: row.registrationReceiptCiphertext,
          originalReceiveReceipt: row.receiveReceiptCiphertext,
          receiveReceiptMeaning: 'original-issued-fact', migratedReceiptMeaning: 'restored-local-mapping-requires-fresh-authority' })) };
      await tx.webMutationReceipt.create({ data: { teacherId, clientRequestId: `privacy-import:${bundle.digest}`, fingerprint: bundle.digest, ciphertext: encrypt(JSON.stringify({ ...bundle.summary, restoration }), keys.field) } });
      return { ...bundle.summary, alreadyImported: false };
    }, { timeout: 120000, maxWait: 10000 });
  } catch (error) {
    for (const key of written) {
      let removed = false;
      for (let attempt = 0; attempt < 3 && !removed; attempt++) {
        try { await storage.delete(key); removed = true; } catch (cleanupError) { if (cleanupError.code === 'ENOENT') removed = true; }
      }
      if (!removed) console.error('privacy.import.cleanup_required', { teacherId, encryptedOrphanPath: key });
    }
    throw error;
  }
  }
  if(needsAuthority) return registry.$transaction(async authority=> {
    await authority.$queryRawUnsafe('SELECT 1 AS locked FROM pg_advisory_xact_lock_shared(20261002,17)');
    return executeRestore(authority);
  },{timeout:180000,maxWait:10000});
  return executeRestore(registry);
}
