#!/usr/bin/env node
/**
 * 账户注销脚本（P7-P1 · t43，t37 设计 §3 隐私删除权；P8 t8 扩展 --cleanup-media）。
 *
 * 用法：
 *   npm -w @teacher-platform/ops run deactivate-teacher -- --teacher-id <id> [--dry-run] [--confirm] [--cleanup-media]
 *
 * 流程（t37 §3，事务边界：先 DROP 独立库、后删 TeacherRegistry，防「可登录无数据」态）：
 * 1. 前置检查（只读）：会话、未决动作、运行任务及未结算/未知/超额 AI 调用；
 *    任一未决业务或非 reported/reconciled AI 调用 → 阻止；
 * 2. 备份留证：dump 该教师独立库（若非共享库）+ 共享库到 BACKUP_ROOT/deactivated/（复用 db-backup 双校验）；
 * 3. 留证成功后持有 AI 预算同一事务锁复查调用，冻结账号并删除会话；随后可选媒体清理：先备份留证 .data/media/<teacherId>/ 打包为
 *    media-<teacherId>-<ts>.tar（sha256）到 deactivated/ 并登记 registry.log，成功后才物理删除
 *    .data/media/<teacherId>/——与 DROP DATABASE 同一 --confirm 门禁；
 * 4. DROP 教师独立库（assertSafeTeacherDatabaseName + pg_terminate_backend；共享库/开发库 teacher_platform 禁删）；
 * 5. 同一预算锁内事务删除账号及其共享反馈/配置/用量/渠道/会话、精确邮箱匹配的邀请；reported/reconciled 预算去标识化保留平台累计；
 *    此步骤不清理共享库全部教学业务资料，不代表完整共享业务资料删除闭环；
 * 6. 注销登记簿：追加 BACKUP_ROOT/deactivated/registry.log（谁/何时/哪个教师/备份引用）——t37 §4 备份残留合规缓解。
 *
 * 安全：
 * - --confirm 是硬性二次确认（缺省拒绝执行）；
 * - --dry-run 只报告不执行；
 * - 禁删共享库 teacher_platform（开发库红线）；教师不存在 → 明确错误（幂等）；
 * - --cleanup-media 必须先备份留证成功才物理删除媒体目录（与备份留证纪律一致）。
 */

import { chmod, lstat, mkdir, open, rm, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import {
  assertSafeBaseUrl,
  assertSafeTeacherDatabaseName,
  SHARED_DB_NAME,
} from '../lib/db-safety.mjs';
import {
  databaseNameFromUrl,
  loadDatabaseUrl,
  projectRoot,
  psqlMaintenance,
  psqlQuery,
  quoteIdentifier,
  quoteLiteral,
  run,
  withDatabase,
} from '../lib/pg-utils.mjs';
import { dumpOneDatabase, buildDumpFileName } from './db-backup.mjs';

const SHARED_DB = SHARED_DB_NAME;
async function privateEvidenceDirectory(rootDir) {
  await mkdir(rootDir,{recursive:true,mode:0o700});
  if(!(await lstat(rootDir)).isDirectory())throw new Error('SAFETY_BLOCK: 注销留证根目录必须为真实目录');
  await chmod(rootDir,0o700);
}
export function teacherDatabaseExists(sourceUrl,databaseName) {
  return psqlMaintenance(withDatabase(sourceUrl,'postgres'),`SELECT 1 FROM pg_database WHERE datname=${quoteLiteral(databaseName)}`).length>0;
}
/** 注销留证根目录：调用时求值（BACKUP_ROOT env 可被测试注入）。 */
export function deactivatedRoot() {
  return process.env.BACKUP_ROOT
    ? resolve(process.env.BACKUP_ROOT, 'deactivated')
    : (process.platform === 'win32'
      ? `${process.env.TEMP || 'C:/Windows/Temp'}/teacher-platform-backups/deactivated`
      : '/var/backups/teacher-platform/deactivated');
}

/** 媒体存储根（MEDIA_STORAGE_ROOT env 优先；缺省 monorepo 根 .data——与后端 createStorage 同根约定）。 */
export function resolveMediaRoot() {
  return process.env.MEDIA_STORAGE_ROOT
    ? resolve(process.env.MEDIA_STORAGE_ROOT)
    : resolve(projectRoot, '.data');
}

/** teacherId 路径安全校验：仅字母数字下划线连字符（防目录穿越）。 */
export function assertSafeMediaTeacherId(teacherId) {
  if (!/^[A-Za-z0-9_-]+$/.test(teacherId)) {
    throw new Error(`SAFETY_BLOCK: teacherId 含非法路径字符: ${teacherId}`);
  }
  return teacherId;
}

/**
 * 媒体清理（P8 t8 缺口2修复）：先备份留证（tar + sha256 + registry.log），成功后才物理删除。
 * @param {string} mediaRoot 媒体存储根
 * @param {string} teacherId
 * @param {string} deactivatedRoot 留证目录
 * @returns {Promise<{skipped?: boolean, reason?: string, archived?: boolean, tarFile?: string|null, sha256?: string|null}>}
 */
export async function cleanupMediaEvidence(mediaRoot, teacherId, deactivatedRoot) {
  assertSafeMediaTeacherId(teacherId);
  const mediaDir = resolve(mediaRoot, 'media', teacherId);
  if (!existsSync(mediaDir)) {
    return { skipped: true, reason: 'no-media-dir', tarFile: null, sha256: null };
  }

  await privateEvidenceDirectory(deactivatedRoot);
  const now = new Date();
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const stamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  const tarFile = `media-${teacherId}-${stamp}-${randomBytes(4).toString('hex')}.tar`;
  const tarAbsolute = resolve(deactivatedRoot, tarFile);
  const privateTar=await open(tarAbsolute,'wx',0o600);
  await privateTar.close();
  await chmod(tarAbsolute,0o600);

  // 打包（bsdtar/GNU tar 通用；-C 指定父目录，只打包 teacherId 子目录）
  const result = run('tar', ['-cf', tarAbsolute, '-C', resolve(mediaRoot, 'media'), teacherId], {});
  if (result.error || result.status !== 0) {
    throw new Error(`媒体留证打包失败: ${result.error?.message ?? result.stderr?.trim() ?? 'tar failed'}`);
  }
  await chmod(tarAbsolute,0o600);

  // sha256 校验
  const fileStat = await stat(tarAbsolute);
  if (fileStat.size === 0) {
    throw new Error('媒体留证打包为空——拒绝删除（安全红线）');
  }
  const sha256 = await sha256File(tarAbsolute);

  // 登记簿（与 deactivate 同簿，action 区分）
  await appendRegistryLog(deactivatedRoot, {
    ts: now.toISOString(),
    operator: process.env.OPERATOR ?? 'ops-cli',
    teacherId,
    action: 'media-cleanup',
    mediaTar: tarFile,
    mediaSha256: sha256,
  });

  // 留证成功 → 物理删除
  await rm(mediaDir, { recursive: true, force: true });
  return { skipped: false, archived: true, tarFile, sha256 };
}

/** 流式 sha256（大文件不整读内存）。 */
export async function sha256File(filePath) {
  const hash = createHash('sha256');
  const stream = createReadStream(filePath);
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest('hex');
}

export function parseArgs(argv) {
  const args = { teacherId: undefined, dryRun: false, confirm: false, cleanupMedia: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--teacher-id') args.teacherId = argv[++i];
    else if (arg === '--dry-run') args.dryRun = true;
    else if (arg === '--confirm') args.confirm = true;
    else if (arg === '--cleanup-media') args.cleanupMedia = true;
    else if (arg.startsWith('--')) throw new Error(`未知参数: ${arg}`);
  }
  if (!args.teacherId) {
    throw new Error('用法: deactivate-teacher --teacher-id <id> [--dry-run] [--confirm] [--cleanup-media]');
  }
  return args;
}

/** 前置检查只读；预算表不可用时失败关闭，不把未知调用当成零。 */
export function preflight(sourceUrl, databaseName, teacherId) {
  const activeSessions = Number(psqlQuery(
    sourceUrl,
    SHARED_DB,
    `SELECT COUNT(*) FROM "SessionStore" WHERE "teacherId" = ${quoteLiteral(teacherId)} AND "expiresAtTs" > now()`,
  )[0] ?? 0);
  const unresolvedBudgetReservations = Number(psqlQuery(
    sourceUrl, SHARED_DB,
    `SELECT COUNT(*) FROM "AiBudgetReservation" WHERE "teacherId" = ${quoteLiteral(teacherId)} AND ("state" IS NULL OR "state" NOT IN ('reported', 'reconciled'))`,
  )[0] ?? 0);

  // 独立库里的业务前置检查（共享库模式跳过——业务表在共享库但按教师过滤查询同样可行）
  let pendingActions = 0;
  let runningExecutions = 0;
  // Only positive catalog evidence of absence permits skipping these checks.
  // Permissions, missing tables and transient failures on an existing DB abort.
  if(teacherDatabaseExists(sourceUrl,databaseName)) {
    const pendingSql = `SELECT COUNT(*) FROM "PendingAction" WHERE "teacherId" = ${quoteLiteral(teacherId)} AND "status" IN ('pending','executing')`;
    const pending = psqlQuery(sourceUrl, databaseName, pendingSql);
    pendingActions = Number(pending[0] ?? 0);

    const runningSql = `SELECT COUNT(*) FROM "AgentExecution" WHERE "teacherId" = ${quoteLiteral(teacherId)} AND "status" = 'running'`;
    const running = psqlQuery(sourceUrl, databaseName, runningSql);
    runningExecutions = Number(running[0] ?? 0);
  }

  return { activeSessions, pendingActions, runningExecutions, unresolvedBudgetReservations };
}

/** 备份留证：dump 教师独立库（非共享库）+ 共享库 → BACKUP_ROOT/deactivated/。返回 { teacherDump, sharedDump }。 */
export async function backupEvidence(sourceUrl, databaseName, rootDir) {
  await privateEvidenceDirectory(rootDir);
  const now = new Date();
  const result = { teacherDump: null, sharedDump: null,teacherDatabaseMissing:false };
  const uniqueName=name=>name.replace(/\.dump$/,`-${randomBytes(4).toString('hex')}.dump`);

  if (databaseName !== SHARED_DB) {
    if(teacherDatabaseExists(sourceUrl,databaseName)) {
      const fileName = uniqueName(buildDumpFileName(databaseName, now));
      const absolute = resolve(rootDir, fileName);
      const entry = await dumpOneDatabase(sourceUrl, databaseName, `deactivate-${now.toISOString()}`, absolute);
      if (entry.status !== 'ok') throw new Error(`备份留证失败（${databaseName}）: ${entry.error ?? 'unknown'}`);
      result.teacherDump = fileName;
    } else result.teacherDatabaseMissing=true;
  }

  const sharedFile = uniqueName(buildDumpFileName(SHARED_DB, now));
  const sharedAbsolute = resolve(rootDir, sharedFile);
  const sharedEntry = await dumpOneDatabase(sourceUrl, SHARED_DB, `deactivate-${now.toISOString()}`, sharedAbsolute);
  if (sharedEntry.status !== 'ok') throw new Error(`备份留证失败（${SHARED_DB}）: ${sharedEntry.error ?? 'unknown'}`);
  result.sharedDump = sharedFile;

  return result;
}

/** 注销登记簿：追加 JSON 行（t37 §4 备份残留合规缓解）。 */
export async function appendRegistryLog(rootDir, entry) {
  await privateEvidenceDirectory(rootDir);
  const logPath = resolve(rootDir, 'registry.log');
  if(existsSync(logPath)&&!(await lstat(logPath)).isFile())throw new Error('SAFETY_BLOCK: 注销登记簿必须为普通文件');
  const log=await open(logPath,'a+',0o600);
  try {
    await log.chmod(0o600);
    // A crashed append can leave an incomplete final line. Preserve all complete
    // fsynced facts and discard only that tail before appending the next fact.
    const {size}=await log.stat();
    if(size){
      const end=Buffer.alloc(1);await log.read(end,0,1,size-1);
      if(end[0]!==10){
        let position=size,boundary=0;
        while(position>0){
          const length=Math.min(65536,position);position-=length;
          const buffer=Buffer.alloc(length);await log.read(buffer,0,length,position);
          const newline=buffer.lastIndexOf(10);
          if(newline>=0){boundary=position+newline+1;break;}
        }
        // Windows append handles do not grant ftruncate rights. Use a separate
        // read/write handle for tail repair and retain O_APPEND for log writes.
        const repair=await open(logPath,'r+');
        try{await repair.truncate(boundary);await repair.sync();}finally{await repair.close();}
      }
    }
    await log.appendFile(`${JSON.stringify({ tool: 'deactivate-teacher', ...entry })}\n`,'utf8');
    await log.sync();
  } finally {await log.close();}
  return logPath;
}

async function evidenceDigest(rootDir,fileName) {
  if(typeof fileName!=='string'||basename(fileName)!==fileName||!fileName.endsWith('.dump'))throw new Error('SAFETY_BLOCK: 注销留证文件名无效');
  const file=resolve(rootDir,fileName);
  if(!(await lstat(file)).isFile())throw new Error('SAFETY_BLOCK: 注销留证必须为普通文件');
  await chmod(file,0o600);
  return sha256File(file);
}

/** Durable prepared evidence survives a crash immediately after DROP. */
export async function readPreparedEvidence(rootDir,teacherId,databaseName) {
  const path=resolve(rootDir,'registry.log');if(!existsSync(path))return null;
  if(!(await lstat(path)).isFile())throw new Error('SAFETY_BLOCK: 注销登记簿必须为普通文件');
  let latest=null,incomplete=false;
  for await(const line of createInterface({input:createReadStream(path),crlfDelay:Infinity})) {
    if(!line.trim())continue;
    let entry;try{entry=JSON.parse(line);}catch{incomplete=true;continue;}
    if(incomplete)throw new Error('SAFETY_BLOCK: 注销登记簿中部存在损坏记录');
    if(entry.action==='deactivation-prepared'&&entry.teacherId===teacherId&&entry.databaseName===databaseName)latest=entry;
  }
  if(!latest)return null;
  for(const field of ['teacherDump','sharedDump']) {
    if(await evidenceDigest(rootDir,latest[field])!==latest[`${field}Sha256`])throw new Error('SAFETY_BLOCK: 原注销留证摘要不匹配，禁止无证据继续');
  }
  return latest;
}

/** 删除独立教师库：terminate 连接后 DROP（共享库禁删；库名过 assertSafeTeacherDatabaseName）。 */
export function dropTeacherDatabase(maintenanceUrl, databaseName, sourceDatabaseName) {
  if (databaseName === SHARED_DB) {
    throw new Error('SAFETY_BLOCK: 禁止删除共享库/开发库 teacher_platform');
  }
  assertSafeTeacherDatabaseName(databaseName, sourceDatabaseName);
  psqlMaintenance(
    maintenanceUrl,
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = ${quoteLiteral(databaseName)} AND pid <> pg_backend_pid()`,
  );
  psqlMaintenance(maintenanceUrl, `DROP DATABASE IF EXISTS ${quoteIdentifier(databaseName)}`);
}

/** Same lock as ai-budget-service reserve/settle; check constraints abort the whole transaction. */
function budgetDeletionGuardSql(teacherId) {
  return `SET LOCAL lock_timeout = '10s';
    SELECT pg_advisory_xact_lock(20261002, 17);
    CREATE TEMP TABLE "_deactivate_budget_guard" (
      "unresolvedCalls" BIGINT CONSTRAINT "SAFETY_BLOCK_unsettled_AI_budget" CHECK ("unresolvedCalls" = 0)
    ) ON COMMIT DROP;
    INSERT INTO "_deactivate_budget_guard" SELECT COUNT(*) FROM "AiBudgetReservation"
      WHERE "teacherId" = ${quoteLiteral(teacherId)} AND ("state" IS NULL OR "state" NOT IN ('reported', 'reconciled'));`;
}

/** Persistent deactivating status survives failures/retries and is not a routine admin disable. */
export function freezeTeacherForDeactivation(sourceUrl, teacherId) {
  const result = psqlQuery(sourceUrl, SHARED_DB, `BEGIN;
    ${budgetDeletionGuardSql(teacherId)}
    UPDATE "TeacherRegistry" SET "status" = 'deactivating', "updatedAtTs" = clock_timestamp()
      WHERE "id" = ${quoteLiteral(teacherId)} RETURNING 'teacher-frozen';
    DELETE FROM "SessionStore" WHERE "teacherId" = ${quoteLiteral(teacherId)};
    COMMIT;`);
  return result.includes('teacher-frozen');
}

/** Scoped account cleanup. Settled (reported/reconciled) holds remain in platform sums with fresh, unlinked identifiers. */
export function deleteTeacherRecord(sourceUrl, teacherId) {
  const owner = quoteLiteral(teacherId);
  const result = psqlQuery(sourceUrl, SHARED_DB, `BEGIN;
    ${budgetDeletionGuardSql(teacherId)}
    DELETE FROM "I2AssessmentOperation" WHERE "teacherId"=${owner};
    DELETE FROM "I2AssessmentAttempt" WHERE "teacherId"=${owner};
    DELETE FROM "I2AssessmentPackage" WHERE "teacherId"=${owner};
    DELETE FROM "I2AssessmentTransport" WHERE "teacherId"=${owner};
    DELETE FROM "I2AssessmentRevocation" WHERE "teacherId"=${owner};
    DELETE FROM "TeachingContentGrant" WHERE "ownerTeacherId"=${owner} OR "collaboratorTeacherId"=${owner};
    DELETE FROM "TeachingContentReceipt" WHERE "teacherId"=${owner};
    DELETE FROM "TeachingContentDocument" WHERE "teacherId"=${owner};
    DELETE FROM "UserRequirement" WHERE "teacherId" = ${owner};
    DELETE FROM "ProviderUsage" WHERE "teacherId" = ${owner};
    DELETE FROM "ProviderConfig" WHERE "teacherId" = ${owner};
    DELETE FROM "ChannelMessage" WHERE "teacherId" = ${owner};
    DELETE FROM "ChannelConversation" WHERE "teacherId" = ${owner};
    DELETE FROM "ChannelIdentity" WHERE "teacherId" = ${owner};
    DELETE FROM "SessionStore" WHERE "teacherId" = ${owner};
    DELETE FROM "TeacherInvitation" WHERE "email" = (SELECT "email" FROM "TeacherRegistry" WHERE "id" = ${owner});
    UPDATE "AiBudgetReservation" SET "teacherId" = 'privacy_erased', "id" = 'privacy_erased_' || gen_random_uuid()::text,
      "taskId" = NULL, "executionId" = NULL
      WHERE "teacherId" = ${owner} AND "state" IN ('reported', 'reconciled');
    DELETE FROM "TeacherRegistry" WHERE "id" = ${owner} RETURNING 'teacher-deleted';
    COMMIT;`);
  return result.includes('teacher-deleted');
}

export async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.confirm && !args.dryRun) {
    throw new Error('SAFETY_BLOCK: 注销是删除操作，必须显式 --confirm 二次确认（或 --dry-run 预演）');
  }

  const baseUrl = loadDatabaseUrl();
  const { url: sourceUrl } = assertSafeBaseUrl(baseUrl);
  const maintenanceUrl = withDatabase(sourceUrl, 'postgres');
  const rootDir = resolve(deactivatedRoot());

  // 读教师
  const accountRows = psqlQuery(
    sourceUrl,
    SHARED_DB,
    `SELECT row_to_json(t) FROM (SELECT "id","email","displayName","status","databaseName" FROM "TeacherRegistry" WHERE "id" = ${quoteLiteral(args.teacherId)}) t`,
  );
  if (accountRows.length === 0) {
    throw new Error(`教师不存在（id=${args.teacherId}）——幂等：无需注销`);
  }
  const account = JSON.parse(accountRows[0]);
  const databaseName = account.databaseName ?? SHARED_DB;
  let previousEvidence=null;
  if(databaseName!==SHARED_DB&&!teacherDatabaseExists(sourceUrl,databaseName)) {
    if(account.status==='deactivating')previousEvidence=await readPreparedEvidence(rootDir,args.teacherId,databaseName);
    if(!previousEvidence)throw new Error('SAFETY_BLOCK: 教师库缺失且无完整注销续作留证，禁止继续删除账号');
  }

  // 1. 前置检查
  const pre = preflight(sourceUrl, databaseName, args.teacherId);
  process.stdout.write(`preflight: activeSessions=${pre.activeSessions} pendingActions=${pre.pendingActions} runningExecutions=${pre.runningExecutions} unresolvedBudgetReservations=${pre.unresolvedBudgetReservations}\n`);
  if (pre.pendingActions > 0 || pre.runningExecutions > 0 || pre.unresolvedBudgetReservations > 0) {
    throw new Error(`SAFETY_BLOCK: 存在未决 PendingAction(${pre.pendingActions})、running AgentExecution(${pre.runningExecutions}) 或未结算/未知/超额 AI 调用(${pre.unresolvedBudgetReservations})——须先处理再注销`);
  }

  const actions = [
    `备份留证 → ${rootDir}/（教师库${databaseName !== SHARED_DB ? ' + ' + databaseName : ''} + 共享库）`,
    '预算锁内复查 AI 调用 → 账号标记 deactivating 并删除会话',
    ...(args.cleanupMedia
      ? [`媒体留证+删除 → ${rootDir}/media-${args.teacherId}-<ts>.tar + .data/media/${args.teacherId}/（先留证后删）`]
      : []),
    databaseName !== SHARED_DB ? `DROP DATABASE ${databaseName}` : '（共享库模式：不删库；不清理全部教学业务资料）',
    `事务删除 TeacherRegistry ${args.teacherId} 及本教师共享反馈/配置/用量/渠道/会话、精确邮箱邀请；已结算预算去标识化保留平台累计`,
    `追加注销登记簿 ${rootDir}/registry.log`,
  ];
  process.stdout.write(`[${args.dryRun ? 'DRY-RUN' : 'EXECUTE'}] 注销教师 ${args.teacherId} (${account.email}; status=${account.status})\n`);
  for (const action of actions) process.stdout.write(`  - ${action}\n`);

  if (args.dryRun) {
    process.stdout.write(JSON.stringify({ tool: 'deactivate-teacher', dryRun: true, teacherId: args.teacherId, actions }) + '\n');
    return;
  }

  // 2. 备份留证
  const evidence=await backupEvidence(sourceUrl,databaseName,rootDir);
  if(evidence.teacherDatabaseMissing&&!previousEvidence)throw new Error('SAFETY_BLOCK: 备份期间教师库消失，缺少原注销留证');
  const teacherDump=evidence.teacherDump??previousEvidence?.teacherDump??null,sharedDump=evidence.sharedDump;
  await appendRegistryLog(rootDir,{ts:new Date().toISOString(),teacherId:args.teacherId,databaseName,action:'deactivation-prepared',
    teacherDump,sharedDump,teacherDumpSha256:teacherDump?await evidenceDigest(rootDir,teacherDump):null,
    sharedDumpSha256:await evidenceDigest(rootDir,sharedDump)});
  process.stdout.write(`backup evidence: teacher=${teacherDump ?? '(skipped)'} shared=${sharedDump}\n`);

  // Serialize with reserve: an earlier hold blocks freezing; later reserves see deactivating.
  if (!freezeTeacherForDeactivation(sourceUrl, args.teacherId)) throw new Error('冻结账号失败（记录不存在）——未开始媒体清理或删库');
  process.stdout.write('account deactivating: sessions revoked; AI reservations rechecked\n');

  // 2.5 [--cleanup-media] 媒体清理：先留证后删（与备份留证纪律一致；失败即中止，不继续注销）
  let mediaCleanup = null;
  if (args.cleanupMedia) {
    mediaCleanup = await cleanupMediaEvidence(resolveMediaRoot(), args.teacherId, rootDir);
    process.stdout.write(
      mediaCleanup.skipped
        ? `media cleanup: skipped (${mediaCleanup.reason})\n`
        : `media cleanup: archived=${mediaCleanup.tarFile} sha256=${mediaCleanup.sha256}\n`,
    );
  }

  // 3. DROP 独立库（共享库跳过）
  if (databaseName !== SHARED_DB) {
    dropTeacherDatabase(maintenanceUrl, databaseName, databaseNameFromUrl(sourceUrl));
    process.stdout.write(`dropped database: ${databaseName}\n`);
  }

  // 4. 删除 TeacherRegistry + 会话
  const deleted = deleteTeacherRecord(sourceUrl, args.teacherId);
  if (!deleted) throw new Error('删除 TeacherRegistry 失败（记录不存在）——需人工核查');
  process.stdout.write(`deleted TeacherRegistry: ${args.teacherId}\n`);

  // 5. 注销登记簿
  const logPath = await appendRegistryLog(rootDir, {
    ts: new Date().toISOString(),
    operator: process.env.OPERATOR ?? 'ops-cli',
    teacherId: args.teacherId,
    email: account.email,
    displayName: account.displayName,
    databaseName,
    teacherDump,
    sharedDump,
    mediaCleanup: mediaCleanup
      ? { archived: !mediaCleanup.skipped, tarFile: mediaCleanup.tarFile, sha256: mediaCleanup.sha256, reason: mediaCleanup.reason }
      : undefined,
    action: 'deactivate',
  });
  process.stdout.write(`registry log: ${logPath}\n`);

  process.stdout.write(JSON.stringify({
    tool: 'deactivate-teacher',
    dryRun: false,
    teacherId: args.teacherId,
    email: account.email,
    databaseName,
    deleted: true,
    teacherDump,
    sharedDump,
    mediaCleanup,
    registryLog: logPath,
  }) + '\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
