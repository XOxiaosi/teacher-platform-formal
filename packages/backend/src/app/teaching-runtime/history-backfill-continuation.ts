import type { ConversationTurn, PrismaClient } from '@prisma/client';
import { conversationTurnSourceVersion, parseSourceRefs } from '../../features/teaching-tasks/teaching-task-sources.js';
import { decryptFieldValue, decryptJsonFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import { createDatabaseTrustedClock } from '../../shared/trusted-clock/index.js';
import { INTENT_ACTION, intentHash, object } from './deferred-intent-format.js';
import { SHARED_HISTORICAL_COMPLETION_TOOL } from './shared-historical-completion-proposal.js';
import { GROUP_ATTENDANCE_QUESTION } from './shared-historical-completion-snapshot.js';
import { explicitReviewRequested, historicalGroupWriteExcluded, naturalHistoricalGroupRequest } from './source-write-scope.js';
import type { TeachingQueryTools } from './teaching-query-tools.js';
import { attendanceSupplement, explicitBackfillSupplement, nameCorrection, normalizedFollowUp } from './backfill-follow-up.js';

export const HISTORICAL_BACKFILL_CONTEXT_PREFIX = '同一笔历史补录的近期对话。按教师原话接续学生、日期、出勤和扣次，沿用最近明确的截止日期或堂数。教师明确要求补录或补齐出勤后，资料齐全即可保存；缺哪项就直接问哪项。助手以前的说明只供参考，保存以正式回执为准。\n';

const count = '(?:[1-9]\\d{0,2}|[一二三四五六七八九十百两]{1,4})';
const calendarPart = '(?:\\d{1,2}|[一二三四五六七八九十]{1,3})';
const day = `(?:\\d{4}[-/]\\d{1,2}[-/]\\d{1,2}|\\d{1,2}/\\d{1,2}|(?:\\d{4}年)?${calendarPart}月${calendarPart}[日号]?)`;
const slice = new RegExp(`^(?:请|帮我|你自己|先)?(?:只)?(?:录入|补录|补|处理)前${count}(?:堂|次|节)(?:课)?$|^(?:先)?(?:只|仅)?(?:补录|补|录入|录|处理)到${day}$|^(?:你自己|先|请)?分(?:成)?${count}(?:次|批)(?:补录|录入|来)?$`, 'u');
const continueWrite = /^(?:继续|按(?:上次|刚才)(?:确认的|的范围)?)(?:补录|录入)$/u;
const attendanceAssent = /^(?:对|对的|是|是的|没错)[\s。！!]*$/u;
function isAttendanceQuestion(text: string) {
  if (text.trim() === GROUP_ATTENDANCE_QUESTION) return true;
  const questions = text.split('\n').filter(line => line.startsWith('待补充：'));
  return questions.length === 1 && questions[0] === `待补充：${GROUP_ATTENDANCE_QUESTION}`;
}
const confirmation = /^(?:好|好的|对|对的|行|可以|确认|同意|没错|就这样)(?:你(?:还)?写不进去吗)?$|^(?:再试(?:一(?:次|下))?|再次尝试|重试|继续|按(?:上次|刚才)(?:确认的)?(?:继续|处理)|上次确认(?:的)?(?:继续|补录|录入)?)$/u;
const attendance = /^(?:是|对)?(?:他俩|两人|他们|她们|他|她)?(?:每次|每堂)?(?:都到(?:了)?|都出勤|全勤|没有缺勤)$|^(?:是我)?(?:之前)?(?:把名字)?打错了(?:叫|是)[\p{Script=Han}·]{2,8}(?:是)?(?:每次|每堂)(?:都到|都出勤)$/u;
const explicitBackfill = /(?:补录|补登|补记).{0,24}(?:历史|课|出勤)|(?:历史课|历史课次|历史课程|历史出勤|小班课|课次).{0,18}(?:补录|补登|补记|登记|录入)/u;
const historicalDates = /(?:\d{1,2}|[一二三四五六七八九十]{1,3})月份?.{0,28}(?:课|堂|次|节)/u;
const unrelated = /家校|家长|家庭情况|家庭住址|联系电话|手机号|身份证|微信号|账号密码|反馈|学情|讲评|备忘|待办|模板|代码|投资|缴费|付款|退款|删除|撤销|撤回|清零|群发|改价|查余额|核对余额|平台异常|不扣|不录|别补|别录|别扣|取消|换成别|另外.{0,12}(?:帮|查|记|写|做)|先不(?:补|录|扣|写)|(?:不|别|不用|无需)(?:再)?(?:继续|重复|办理|处理|执行|保存)|其他老师|隔壁班/u;
const quotedOrConditional = /^(?:如果|假如|比如|引用|转发|转述|家长说|学生说|[“"「『`])/u;

function isFollowUp(text: string): boolean {
  if (text.length > 500 || unrelated.test(text) || quotedOrConditional.test(text.trim())) return false;
  const words = normalizedFollowUp(text);
  return slice.test(words) || continueWrite.test(words) || confirmation.test(words) || attendance.test(words) || attendanceSupplement.test(words)
    || nameCorrection.test(text.trim()) || attendanceAssent.test(words);
}

export function authorizesBackfillFollowUp(text: string, anchor: string, attendanceConfirmed: boolean): boolean {
  if (!isFollowUp(text) || historicalGroupWriteExcluded(anchor)
    || !(naturalHistoricalGroupRequest(anchor) || explicitBackfill.test(anchor))) return false;
  const words = normalizedFollowUp(text);
  return (attendance.test(words) || attendanceSupplement.test(words) || nameCorrection.test(text.trim()) || attendanceConfirmed && attendanceAssent.test(text.trim())) && !explicitReviewRequested(anchor)
    || slice.test(words) && !/^(?:你自己|先|请)?分/u.test(words) || continueWrite.test(words);
}

function historyReply(text: string): string {
  const plan = text.split(/(?:接下来|需要我|你希望我|或者你也可以|你可以先在网页端)/u, 1)[0]?.trim() ?? '';
  return !unrelated.test(plan) && explicitBackfill.test(plan) && /\d{1,2}月|\d{1,2}[/-]\d{1,2}|\d{1,2}[:：]\d{2}|(?:全部|两人|每堂|每次).{0,10}(?:出勤|参加|扣)/u.test(plan) ? plan : '';
}

type MemoryReader = (turnId: string) => ReturnType<TeachingQueryTools['execute']>;
type BackfillScope = { db: PrismaClient; cipher: FieldCipher; teacherId: string; conversationId: string };
type BackfillTurn = Pick<ConversationTurn, 'id' | 'seq' | 'content' | 'createdAtTs' | 'taskId' | 'executionId'>;

async function reviewCardStatus(input: BackfillScope, turn: BackfillTurn): Promise<'pending' | 'cancelled' | 'expired' | undefined> {
  const { taskId, executionId } = turn;
  if (!taskId || !executionId) return;
  const where = { teacherId: input.teacherId, taskId, executionId, kind: 'query', status: 'succeeded' };
  const receipts = await input.db.stepReceipt.findMany({ where: { ...where,
    stepKey: { startsWith: `query:${executionId}:${SHARED_HISTORICAL_COMPLETION_TOOL}:` },
  }, select: { resultRef: true }, orderBy: { createdAtTs: 'desc' }, take: 6 });
  let cancelled = false;
  for (const receipt of receipts) {
    const result = decryptJsonFieldValue(input.cipher, receipt.resultRef);
    const review = object(result) ? result.public : undefined;
    if (!object(review) || review.status !== 'pending_confirmation' || review.saved !== false
      || typeof review.pendingActionId !== 'string' || typeof review.toolCallId !== 'string') continue;
    const card = await input.db.pendingAction.findFirst({ where: { id: review.pendingActionId, toolCallId: review.toolCallId,
      teacherId: input.teacherId, conversationId: input.conversationId, actionName: INTENT_ACTION, batchParentId: null,
      status: { in: ['pending', 'cancelled', 'expired'] },
    }, select: { parameters: true, status: true, expiresAtTs: true } });
    if (!card) continue;
    const plan = decryptJsonFieldValue(input.cipher, card.parameters);
    if (!object(plan) || plan.toolName !== SHARED_HISTORICAL_COMPLETION_TOOL || plan.taskId !== taskId
      || plan.executionId !== executionId || plan.sourceTurnId !== turn.id || plan.sourceSeq !== turn.seq
      || plan.sourceHash !== intentHash(decryptFieldValue(input.cipher, turn.content))) continue;
    if (card.status === 'expired') return 'expired';
    if (card.status === 'pending') {
      const now = await createDatabaseTrustedClock(input.db).now();
      if (now.ok && card.expiresAtTs > now.value) return 'pending';
      return 'expired';
    }
    if (card.status === 'cancelled') cancelled = true;
  }
  if (cancelled) return 'cancelled';
}

async function hasSuccessorReview(input: BackfillScope, source: BackfillTurn, followUps: BackfillTurn[]): Promise<boolean> {
  const version = conversationTurnSourceVersion(source);
  for (const turn of followUps) {
    const { taskId, executionId } = turn;
    if (!taskId || !executionId || await reviewCardStatus(input, turn) !== 'pending') continue;
    // A replacement cancels the earlier card. The new review must have actually
    // read that original teacher turn before it can keep the batch in context.
    const reads = await input.db.stepReceipt.findMany({ where: { teacherId: input.teacherId, taskId, executionId,
      status: 'succeeded', kind: 'query', stepKey: { startsWith: `query:${executionId}:conversation.memory.search:` },
    }, select: { sourceRefs: true }, orderBy: { createdAtTs: 'asc' }, take: 16 });
    if (reads.some(read => parseSourceRefs(read.sourceRefs)?.some(ref => ref.type === 'ConversationTurn'
      && ref.id === source.id && ref.version === version))) return true;
  }
  return false;
}

/** Explicit supplements can read the persisted adjacent batch across days.
 * The caller records the selected reads and still authorizes against the new user turn. */
export async function historyBackfillContinuation(input: BackfillScope & {
  currentSeq: number | null;
  currentCreatedAt: Date;
  message: string;
  readTurn: MemoryReader;
}): Promise<{ anchor: string; context: string; teacherMessages: readonly string[]; attendanceConfirmed: boolean } | undefined> {
  if (input.currentSeq === null || !isFollowUp(input.message)) return;
  const beijingOffset = 8 * 60 * 60_000;
  const dayLength = 24 * 60 * 60_000;
  const dayStart = new Date(Math.floor((input.currentCreatedAt.getTime() + beijingOffset) / dayLength) * dayLength - beijingOffset);
  const rows = await input.db.conversationTurn.findMany({ where: {
    teacherId: input.teacherId, conversationId: input.conversationId, conversation: { teacherId: input.teacherId },
    seq: { lt: input.currentSeq }, createdAtTs: { lte: input.currentCreatedAt },
    role: { in: ['user', 'assistant'] },
  }, select: { id: true, role: true, content: true, seq: true, taskId: true, executionId: true, eventKind: true, createdAtTs: true,
    invalidatedAtTs: true, redactedAtTs: true, mediaAssetIds: true, audioFileRef: true }, orderBy: { seq: 'desc' }, take: 24 });

  let boundary = input.currentSeq;
  let latestReply: string | undefined;
  let attendanceQuestion: string | undefined;
  const teacherTurns: BackfillTurn[] = [];
  let anchored = false;
  for (const row of rows) {
    if (row.role !== 'user' || row.seq === null) continue;
    if (row.invalidatedAtTs || row.redactedAtTs || row.mediaAssetIds.length || row.audioFileRef || teacherTurns.length === 6) break;
    const content = decryptFieldValue(input.cipher, row.content).trim();
    if (row.taskId && (await input.db.taskRuntime.findFirst({ where: { id: row.taskId, teacherId: input.teacherId,
      conversationId: input.conversationId }, select: { status: true } }))?.status === 'cancelled') break;
    // A bare retry/assent cannot resurrect yesterday's permission. An explicit
    // new fact/range can retrieve facts, with writes still bound to this turn.
    if (row.createdAtTs < dayStart && !explicitBackfillSupplement(input.message)) break;
    if (unrelated.test(content) || quotedOrConditional.test(content)) break;
    const reply = row.executionId ? rows.find(candidate => candidate.role === 'assistant' && candidate.eventKind === 'assistant_message'
      && candidate.executionId === row.executionId && candidate.seq !== null && candidate.seq > row.seq! && candidate.seq < boundary) : undefined;
    if (reply?.invalidatedAtTs || reply?.redactedAtTs) break;
    if (!teacherTurns.length && reply && attendanceAssent.test(input.message.trim())
      && isAttendanceQuestion(decryptFieldValue(input.cipher, reply.content))) attendanceQuestion = reply.id;
    const plan = reply ? historyReply(decryptFieldValue(input.cipher, reply.content)) : '';
    const followUp = isFollowUp(content);
    if (!followUp) {
      const reviewStatus = await reviewCardStatus(input, row);
      if (reviewStatus === 'expired' || reviewStatus === 'cancelled' && !await hasSuccessorReview(input, row, teacherTurns)) break;
      anchored = explicitBackfill.test(content) || naturalHistoricalGroupRequest(content);
      if (!anchored && historicalDates.test(content)) {
        const status = plan ? 'pending' : await reviewCardStatus(input, row);
        anchored = status === 'pending' || status === 'cancelled' && await hasSuccessorReview(input, row, teacherTurns);
      }
      if (!anchored) break;
    }
    if (!latestReply && plan && reply) latestReply = reply.id;
    teacherTurns.unshift(row);
    if (anchored) break;
    boundary = row.seq;
  }
  if (!anchored) return;

  const teacher: string[] = [];
  for (const turn of teacherTurns) {
    const text = await checkedText(input.readTurn, turn.id, 'user');
    if (!text) return;
    teacher.push(text);
  }
  const oldReply = latestReply ? await checkedText(input.readTurn, latestReply, 'assistant') : undefined;
  if (latestReply && !oldReply) return;
  const questionText = attendanceQuestion ? await checkedText(input.readTurn, attendanceQuestion, 'assistant') : undefined;
  const attendanceConfirmed = questionText !== undefined && isAttendanceQuestion(questionText);
  return { anchor: teacher[0]!, teacherMessages: teacher, context: HISTORICAL_BACKFILL_CONTEXT_PREFIX + JSON.stringify({ 教师此前原话: teacher,
    ...(attendanceConfirmed && { 教师本轮答复: '确认这批课每堂都到齐' }),
    ...(oldReply && { 助手此前说明: historyReply(oldReply) }) }), attendanceConfirmed };
}

async function checkedText(readTurn: MemoryReader, turnId: string, role: 'user' | 'assistant'): Promise<string | undefined> {
  const result = await readTurn(turnId);
  if (!result.ok || !result.value || typeof result.value !== 'object' || !('items' in result.value) || !Array.isArray(result.value.items)) return;
  const row = result.value.items.find(item => item?.id === turnId && item.role === role);
  if (role === 'user' && row?.nextContentOffset !== null) return;
  return typeof row?.content === 'string' ? row.content : undefined;
}
