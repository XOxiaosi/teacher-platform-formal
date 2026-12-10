import { err, ok, validationError } from '@teacher-platform/contracts';
import { object } from './deferred-intent-format.js';
import { hasSourceAmount, hasSourceNumber, hasSourcePrice } from './source-numbers.js';
import { operationSource, type SourceOperationTarget } from './source-operation-target.js';
import { sourcePaymentDay, paymentLocalDay } from './source-payment-day.js';

export const SOURCE_WRITE_NOT_AUTHORIZED = '原话没有授权这项操作';

/** Do not let the model invent an explicit correction quantity. Omission still
 * lets the business use case derive the historical quantity from the ledger. */
export function correctionArguments(args: unknown): unknown {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return args;
  const fields = args as Record<string, unknown>;
  if (fields.targetStatus !== 'absent' || !Object.hasOwn(fields, 'deductionUnits')) return args;
  // An absence reverses the original deduction from the ledger. This field
  // expresses a new deduction only when changing a lesson to attended.
  const normalized = { ...fields };
  delete normalized.deductionUnits;
  return normalized;
}

export function correctionDeductionMatchesMessage(message: string, args: unknown): boolean {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return true;
  const value = (args as Record<string, unknown>).deductionUnits;
  if (value === undefined) return true;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return false;
  const match = message.match(/(?:扣|按|计|算|补)(?:课时|课|费)?\s*([0-9]+|零|一|二|两|三|四|五|六|七|八|九|十)\s*(?:节|次|课时)/u);
  if (!match) return false;
  const digit: Record<string, number> = {零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10};
  return (digit[match[1]] ?? Number(match[1])) === value;
}

export function containsSourceEvidence(source: string, evidence: string) {
  const normalize = (value: string) => value.normalize('NFKC').replace(/[\p{P}\p{S}\s]/gu, '');
  const quote = normalize(evidence);
  return quote.length > 0 && normalize(source).includes(quote);
}
export function sourceEvidenceMatchesStudent(source: string, evidence: string, name: string, otherNames: string[]) {
  if (!containsSourceEvidence(source, evidence) || !name) return false;
  const normalize = (value: string) => value.normalize('NFKC').replace(/[\p{P}\p{S}\s]/gu, '');
  const text = normalize(source), quote = normalize(evidence), student = normalize(name);
  const quoteIndex = text.indexOf(quote), nameIndex = text.lastIndexOf(student, quoteIndex + quote.length - 1);
  if (nameIndex < 0 || nameIndex > quoteIndex + quote.length || quoteIndex - nameIndex > 40) return false;
  const between = text.slice(nameIndex + student.length, quoteIndex + quote.length);
  return !otherNames.some(other => other && between.includes(normalize(other)));
}

const rules: Array<[RegExp, RegExp]> = [
  [/^payments\./u, /缴费|交费|付款|收款|支付|预交|充值|交了|缴了|付了|收了|(?:转来|到账).{0,12}(?:元|块)|更正.{0,8}(?:款|金额)/u],
  [/^lessons\.(?:complete|backfill|statusCorrection)/u, /完课|上完|上过|上了|已上|补录|补记|出勤|扣课|扣.{0,6}课时|考勤|缺勤|(?:各|分别).{0,5}上.{0,5}节.{0,8}扣|(?:今天|今日).{0,8}课.{0,4}(?:记了|登记|记上)|更正.{0,6}(?:课时|课次|出勤)/u],
  [/^scheduling\.(?:cancel|rule\.endFrom)/u, /删除|取消|停课|停止|课.{0,8}停(?:一下|掉|了)/u],
];

const unquotedSource = (source: string) => source.replace(/“[^”]*”|「[^」]*」|`[^`]*`|"[^"\n]*"/gu, ' ');

export function historicalGroupWriteExcluded(source: string): boolean {
  const text = unquotedSource(source).trim();
  return !text || /^(?:如果|假如|比如|转发|引用|家长说|学生说|假设|(?:请|帮我|麻烦)?\s*(?:先)?\s*(?:查|看|核对|怎么|如何))|(?:只|仅)(?:查|看|核对)|停止|取消|撤回|撤销/u.test(text)
    || /(?:不要|不用|别|不必|无需|先不|不再).{0,12}(?:补|录入|处理|办理|登记|扣)/u.test(text);
}

export function naturalHistoricalGroupRequest(source: string): boolean {
  if (historicalGroupWriteExcluded(source)) return false;
  const text = unquotedSource(source).trim();
  const historicalCourse = /课/u.test(text) && /[一二三四五六七八九十\d]+月|国庆|上周|上个月|昨天|上过|已经上|之前上|历史/u.test(text);
  return historicalCourse && /(?:请|帮我|麻烦|你帮|直接).{0,8}(?:处理|办理|登记|记下|录入|补上|补录)|^(?:补录|补记|录入)/u.test(text);
}

/** Undo is an independent business write, never an automatic repair step. */
export function explicitUndoRequest(message: string): boolean {
  const text = message.trim();
  if (/(?:不要|不必|无需|别|不能|禁止|不允许).{0,8}(?:撤回|撤销|撤消|撤掉|回滚|回退|还原|undo)/iu.test(text)) return false;
  return /撤回|撤销|撤消|撤掉|回滚|回退|还原|undo|恢复.{0,8}(?:原状|原来|之前|上次)|取消.{0,8}(?:刚才|上次|之前)/iu.test(text);
}

export function explicitReviewRequested(source: string): boolean {
  const text = unquotedSource(source);
  const review = /(?:先|只|仅)\s*(?:(?:给(?:我)?|发(?:给我)?|出|展示|生成|准备)?\s*(?:一张)?\s*(?:核对卡|确认卡|预览)|(?:给我|让我|由我)\s*(?:核对|确认))|(?:确认|核对)(?:完|好)?(?:以后|之后|后)\s*再(?:保存|写入|执行|更正|扣课)/gu;
  return [...text.matchAll(review)].some(match =>
    !/(?:不用|不要|不必|无需|不需要|别)\s*$/u.test(text.slice(0, match.index)));
}

export function validateDebtSource(source: string, amountCents: unknown) {
  const text = unquotedSource(source);
  if (/^(?:如果|假如|比如|转发|引用|家长说|学生说|(?:请|帮我|麻烦)?\s*(?:查|核对|预览))|(?:先别|先不|不要|不用|别).{0,8}(?:登记|记录|保存)|(?:仅|只).{0,8}(?:查|核对|预览)/u.test(text)
    || !/(?:登记|记录|挂账|记(?:下|上|一笔)?).{0,28}(?:欠费|欠款)|(?:欠费|欠款).{0,24}(?:请|直接|现在|立即)(?:登记|记录|挂账|保存)/u.test(text)) {
    return err(validationError('请明确要求登记欠费后再保存', 'authorization'));
  }
  return typeof amountCents === 'number' && hasSourceAmount(text, amountCents / 100)
    ? ok(undefined) : err(validationError('欠费金额须与本轮老师提供的金额一致', 'authorization'));
}
// Value evidence supplements (never replaces) tenant, version and transaction checks.
export function validateSourceWriteScope(source: string, tool: string, args: unknown, now: Date, target?: SourceOperationTarget) {
  if (/^(?:如果|假如|比如|转发|引用|家长说|学生说)/u.test(unquotedSource(source).trim()))
    return err(validationError(SOURCE_WRITE_NOT_AUTHORIZED, 'authorization'));
  const text = operationSource(unquotedSource(source), target);
  if (target && !text.trim()) return err(validationError('本轮原话没有授权所选对象的操作', 'authorization'));
  if (object(args) && object(args.changes) && /其他(?:资料|信息|字段).{0,8}(?:不要|不用|别)/u.test(text)
    && Object.keys(args.changes).some(key => key !== 'unitPriceCents'))
    return err(validationError('本轮只授权修改单价，其他资料未修改', 'authorization'));
  if (tool === 'scheduling.prepare' && object(args) && args.recurrence === 'weekly' && !/每周|每星期|每个星期|每礼拜/u.test(text))
    return err(validationError('原话没有授权每周重复排课，请先确认', 'authorization'));
  if (/(?:隔壁班|其他老师|别的老师|不是我的学生|不在我班)/u.test(text)) return err(validationError('涉及其他老师的学生，请先明确本班对象，未写入', 'authorization'));
  if (/(?:全扣|扣光|扣掉.{0,8}全部|清零)/u.test(text) && !/(?:确认|同意|就这样)/u.test(text)) return err(validationError('清空全部课时需要老师明确确认，未写入', 'authorization'));
  if (/^(?:lessons|payments)\./u.test(tool) && /撤回|撤销/u.test(text.replace(/(?:原因[是为：:]|备注[为：:]).*$/u, ''))) return err(validationError('撤回必须使用原写入回执，不得另写一笔补偿操作', 'authorization'));
  const rule = rules.find(([pattern]) => pattern.test(tool));
  const colloquialComplete = /^lessons\.complete/u.test(tool) && /课.{0,8}结束了/u.test(text) && /(?:记|登记).{0,6}(?:已完成|完成)/u.test(text);
  if (rule && ((!rule[1].test(text) && !colloquialComplete) || /^(?:如果|假如|比如|转发|引用|家长说|学生说)|(?:不要|不用|别|不必|先不).{0,12}(?:缴费|付款|交|付|收|扣|完课|补录|删除|取消|停|动|办理|保存|登记|记录|记账|录入)/u.test(text)))
    return err(validationError(SOURCE_WRITE_NOT_AUTHORIZED, 'authorization'));
  const numericEvidence = (n: unknown) => hasSourceNumber(text, n);
  const dayEvidence = (value: string) => {
    const day = paymentLocalDay(value);
    return day !== undefined && day === sourcePaymentDay(text, now, day);
  };
  const visit = (value: unknown): boolean => {
    if (Array.isArray(value)) return value.every(visit);
    if (!object(value)) return true;
    for (const [key, v] of Object.entries(value)) {
      if (key === 'amount' && !hasSourceAmount(text, v)) return false;
      if (['units', 'lessonCount'].includes(key) && !numericEvidence(v)) return false;
      if (key === 'unitPriceCents') {
        const priceSource = text.split(/[，。；;\n]/u).filter(clause => !/其他(?:资料|信息|字段).{0,8}(?:不要|不用|别)/u.test(clause)).join('，');
        if (typeof v !== 'number' || /不要|不用|别|假如|如果/u.test(priceSource) || !hasSourcePrice(priceSource, v / 100)) return false;
      }
      if (key === 'paidAt' && (typeof v !== 'string' || !dayEvidence(v))) return false;
      if (!visit(v)) return false;
    }
    return true;
  };
  return visit(args) ? ok(undefined) : err(validationError('金额、课时或付款日期与教师原话不符', 'authorization'));
}
