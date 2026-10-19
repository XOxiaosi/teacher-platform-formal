/** One-shot synthetic fixture for the explicitly isolated local Docker preview. */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const PREVIEW_EMAIL = 'a22-review@example.invalid';
export const PREVIEW_COMPLETE = '/app/.data/local-preview-v1.complete.json';
const PENDING = '/app/.data/local-preview-v1.pending.json';
const VERSION = 'local-preview-v1';
class SeedRejected extends Error {}
const reject = message => { throw new SeedRejected(message); };

export function assertLocalPreviewEnvironment(env = process.env) {
  for (const [key, expected] of Object.entries({ TEACHER_PLATFORM_LOCAL_PREVIEW: 'true', LOCAL_SAFE_MODE: 'true',
    PLATFORM_SERVICES_ENABLED: 'false', DSH_RUNTIME_ENABLED: 'false', WECHAT_ILINK_ENABLED: 'false' })) {
    if (env[key] !== expected) reject(`SAFETY_BLOCK: ${key} must be ${expected}`);
  }
  let url;
  try { url = new URL(env.DATABASE_URL); } catch { reject('SAFETY_BLOCK: local preview DATABASE_URL required'); }
  if (!['postgresql:', 'postgres:'].includes(url.protocol) || url.hostname !== 'db' || url.port !== '5432'
    || url.pathname !== '/teacher_platform' || !url.username || !url.password || url.search || url.hash) {
    reject('SAFETY_BLOCK: only db:5432/teacher_platform is accepted');
  }
  return url;
}
export function assertPreviewPassword(password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    reject('SAFETY_BLOCK: inject PREVIEW_PASSWORD with 8 to 128 characters for initial setup');
  }
}
export function assertCompletedPreview(marker, account) {
  if (marker?.version !== VERSION || marker.email !== PREVIEW_EMAIL || typeof marker.teacherId !== 'string' || !marker.teacherId
    || account?.id !== marker.teacherId || account.email !== PREVIEW_EMAIL || account.databaseName !== 'teacher_platform' || account.status !== 'active') {
    reject('SAFETY_BLOCK: preview files and active database do not match; restore database and files volumes together. No reseeding or password reset performed.');
  }
}
async function verifyCompletedPreview(db, marker) {
  const account = await db.teacherRegistry.findUnique({ where: { email: PREVIEW_EMAIL }, select: { id: true, email: true, databaseName: true, status: true } });
  assertCompletedPreview(marker, account);
  console.log('Local preview already initialized; database identity verified, no data or credentials changed.');
}
function saved(path) {
  if (!existsSync(path)) return null;
  let state;
  try { state = JSON.parse(readFileSync(path, 'utf8')); } catch { reject('SAFETY_BLOCK: unreadable preview initialization marker'); }
  if (state.version !== VERSION || state.email !== PREVIEW_EMAIL) reject('SAFETY_BLOCK: unexpected preview initialization marker');
  return state;
}
function persist(path, state) {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(state), { mode: 0o600 });
  renameSync(temporary, path);
}
function result(value, step) {
  if (!value.ok) reject(`Preview initialization failed at ${step}; existing data is preserved (${value.error.code})`);
  return value.value;
}

export async function seedLocalPreview(env = process.env) {
  const url = assertLocalPreviewEnvironment(env);
  const completed = saved(PREVIEW_COMPLETE);
  if (!completed) assertPreviewPassword(env.PREVIEW_PASSWORD);
  const [{ PrismaClient }, { createAuthService }, { createDatabaseTrustedClock }, { createTeachingContentService },
    { createFieldCipherFromEnv }, { createFeedbackV2Service }, { createAssembleParentFeedbackContextUseCase }, { createLessonCompletionUseCase }] = await Promise.all([
    import('@prisma/client'), import('../packages/backend/dist/features/auth/index.js'), import('../packages/backend/dist/shared/trusted-clock/index.js'),
    import('../packages/backend/dist/features/teaching-content/index.js'), import('../packages/backend/dist/shared/field-encryption/index.js'),
    import('../packages/backend/dist/features/feedback/feedback-v2-service.js'), import('../packages/backend/dist/app/use-cases/assemble-parent-feedback-context/index.js'),
    import('../packages/backend/dist/app/use-cases/lesson-completion/index.js'),
  ]);
  const lockUrl = new URL(url); lockUrl.searchParams.set('connection_limit', '1');
  const lock = new PrismaClient({ datasources: { db: { url: lockUrl.toString() } } });
  const db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  try {
    if (completed) { await verifyCompletedPreview(db, completed); return; }
    // A separate, single-connection client owns the session lock while services use their own transactions.
    await lock.$queryRaw`SELECT 1 AS locked FROM pg_advisory_lock(18425, 1)`;
    const concurrentCompletion = saved(PREVIEW_COMPLETE);
    if (concurrentCompletion) { await verifyCompletedPreview(db, concurrentCompletion); return; }
    mkdirSync('/app/.data', { recursive: true });
    let pending = saved(PENDING);
    const existing = await db.teacherRegistry.findUnique({ where: { email: PREVIEW_EMAIL } });
    const accounts = await db.teacherRegistry.count();
    if (!pending) {
      if (accounts !== 0) reject('SAFETY_BLOCK: first initialization requires an empty dedicated preview account registry');
      pending = { version: VERSION, email: PREVIEW_EMAIL, teacherId: null };
      persist(PENDING, pending);
    } else if (accounts !== (existing ? 1 : 0) || (pending.teacherId && pending.teacherId !== existing?.id)) {
      reject('SAFETY_BLOCK: preview account ownership changed; no reseeding or password reset performed');
    }
    const auth = createAuthService({ prisma: db, clock: createDatabaseTrustedClock(db) });
    const teacherId = existing?.id ?? result(await auth.register({ email: PREVIEW_EMAIL, password: env.PREVIEW_PASSWORD, displayName: '功能验收（合成数据）' }), 'account').teacher.id;
    if (existing && (existing.databaseName !== 'teacher_platform' || existing.status !== 'active')) reject('SAFETY_BLOCK: preview account route or status changed');
    persist(PENDING, { ...pending, teacherId });
    const cipher = createFieldCipherFromEnv();
    if (!cipher) reject('SAFETY_BLOCK: preview field encryption key is required');
    async function once(model, data) {
      const row = await model.findUnique({ where: { id: data.id } }) ?? await model.create({ data });
      if (row.teacherId !== teacherId) reject('SAFETY_BLOCK: synthetic fixture identifier belongs to another account');
      return row;
    }
    const student = await once(db.student, { id: 'local_preview_a22_student_v1', teacherId, name: '合成同学', grade: '初二' });
    const content = createTeachingContentService({ getClient: async () => db, cipher });
    const create = async (key, input) => result(await content.create({ teacherId, requestId: `${VERSION}-${key}`, ...input }), key);
    const folder = await create('folder', { kind: 'folder', payload: { title: '电学资料（合成）' } });
    await create('resource', { kind: 'resource', parentId: folder.id, payload: { title: '欧姆定律讲义（合成）', subject: '物理', grade: '初二', tags: ['合成验收'],
      markdown: '## 欧姆定律\n\n电流与电压的关系为 $I=\\frac{U}{R}$。\n\n| 电压 | 电阻 | 电流 |\n|---|---|---|\n| 6 V | 3 Ω | 2 A |', extractedText: '欧姆定律：I=U/R。' } });
    await create('exercise', { kind: 'exercise', studentId: student.id, payload: { title: '电学练习（合成）', markdown: '## 题目\n\n电阻为3Ω，电压为6V，求电流。\n\n## 答案\n\n$I=\\frac{6}{3}=2\\,\\mathrm{A}$。' } });
    const exam = await create('exam', { kind: 'exam', payload: { title: '电学检测（合成）', subject: '物理', examDate: '2026-10-18',
      questions: [{ id: '1', fullScore: 5, type: '选择题', knowledgePoints: ['欧姆定律'] }, { id: '2', fullScore: 10, type: '计算题', knowledgePoints: ['电功率'] }] } });
    result(await content.importCsv({ teacherId, requestId: `${VERSION}-answers`, studentId: student.id, examId: exam.id, examVersion: exam.version, csv: '题号,得分,错因\n1,5,\n2,4,公式选择错误' }), 'answers');
    const observation = await once(db.studentRecord, { id: 'local_preview_a22_observation_v1', teacherId, studentId: student.id, category: 'lesson_observation',
      summary: cipher.encrypt('合成课堂事实：主动验算两道计算题。'), occurredAtTs: new Date('2026-10-18T06:00:00Z'), reviewStatus: 'confirmed', visibility: 'parent_shareable' });
    await once(db.studentRecord, { id: 'local_preview_a22_memo_v1', teacherId, studentId: student.id, category: 'general_note',
      summary: cipher.encrypt('课堂备忘：讲了弹簧临界问题。同堂另一位学生的姓名待补充；本条只记入学生档案。'), occurredAtTs: new Date('2026-10-18T07:00:00Z'), reviewStatus: 'confirmed', visibility: 'internal_only' });
    const feedback = createFeedbackV2Service({ getClient: async () => db, cipher, context: createAssembleParentFeedbackContextUseCase({ prisma: db, cipher }) });
    const selection = { recordIds: [observation.id] };
    const context = result(await feedback.context(teacherId, student.id, selection), 'feedback-context');
    const draft = result(await feedback.saveDraft({ teacherId, studentId: student.id, clientRequestId: `${VERSION}-feedback`, ...selection,
      title: '检查习惯（合成草稿）', content: '今天主动验算了两道计算题。建议下次继续保留验算步骤。',
      evidenceVersions: context.evidence.map(item => ({ id: item.id, type: item.type, sourceVersion: item.sourceVersion })) }), 'feedback');
    if (!draft.saved) reject('Preview feedback has not been saved; initialization remains retryable');
    const schedule = await once(db.schedule, { id: 'local_preview_a22_schedule_v1', teacherId, studentId: student.id, type: 'lesson', title: '合成历史补录',
      scheduledStartTs: new Date('2026-10-15T08:00:00Z'), scheduledEndTs: new Date('2026-10-15T09:00:00Z'), status: 'planned', participants: { create: [{ teacherId, studentId: student.id }] } });
    result(await createLessonCompletionUseCase({ getClient: async () => db, cipher }).completeLesson({ teacherId, scheduleId: schedule.id,
      attendance: [{ studentId: student.id, status: 'attended', deductionUnits: 3, expectedBalance: 0 }] }), 'historical-completion');
    const analysis = result(await content.analytics({ teacherId, studentId: student.id }), 'analysis');
    const ledger = await db.lessonLedgerEntry.aggregate({ where: { teacherId, studentId: student.id }, _sum: { lessonDelta: true } });
    if (analysis.history.length !== 1 || analysis.history[0].score !== 9 || analysis.history[0].fullScore !== 15 || ledger._sum.lessonDelta !== -3) {
      reject('Preview fixture verification failed; no completion marker written');
    }
    persist(PREVIEW_COMPLETE, { version: VERSION, email: PREVIEW_EMAIL, teacherId });
    console.log(`Local preview initialized with synthetic data for ${PREVIEW_EMAIL}; models and WeChat are disabled.`);
  } finally { await Promise.allSettled([db.$disconnect(), lock.$disconnect()]); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  seedLocalPreview().catch(error => {
    console.error(error instanceof SeedRejected ? error.message : 'Local preview initialization failed; existing data preserved. Retry after checking the local container.');
    process.exitCode = 1;
  });
}
