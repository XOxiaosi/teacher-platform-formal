import { sourceNumber } from './source-numbers.js';

export const attendanceSupplement = /^(?:是|对)?(?:他俩|两人|他们|她们|他|她)?(?:(?:每次|每堂|每节)都(?:到(?:了)?|来(?:了)?|出勤)|一次没落(?:都按出勤记)?|都(?:到(?:了)?|出勤)|全勤|没有缺勤)$/u;
export const nameCorrection = /^(?:名字(?:写|打)错了[，,]?|是我(?:之前)?(?:把名字)?打错了[，,]?)?([\p{Script=Han}·]{2,8})(?:改成|改为|应为)([\p{Script=Han}·]{2,8})$/u;
// The default year is only for lexical recognition. Actual range validation
// always passes the historical sessions' year, without consulting wall time.
export function normalizedFollowUp(text: string, year = 2000): string {
  return text.replace(/[\s，。！？、；：,!?;:]/gu, '')
    .replace(/^(?:那就|那么|就先)/u, '')
    .replace(/((?:补录|补|录入|录|处理)到)([\d一二两三四五六七八九十]{1,3})月底/u, (all, prefix: string, monthWord: string) => {
      const month = sourceNumber(monthWord);
      return month && month <= 12 ? `${prefix}${month}月${new Date(Date.UTC(year, month, 0)).getUTCDate()}日` : all;
    });
}
export function explicitBackfillSupplement(text: string): boolean {
  const words = normalizedFollowUp(text);
  return attendanceSupplement.test(words) || nameCorrection.test(text.trim())
    || /^(?:先)?(?:只|仅)?(?:补录|补|录入|录|处理)(?:到|前)/u.test(words);
}

/** Corrections form one alias group; its latest explicit name wins, including
 * a correction back to an earlier spelling. This never merges student rows. */
export function supersededStudentNames(messages: readonly string[]): Set<string> {
  const aliases = new Map<string, Set<string>>(), superseded = new Set<string>();
  for (const message of messages) {
    const correction = nameCorrection.exec(message.trim());
    if (!correction) continue;
    const previous = correction[1]!, current = correction[2]!;
    const group = new Set([previous, current, ...aliases.get(previous) ?? [], ...aliases.get(current) ?? []]);
    for (const name of group) { aliases.set(name, group); superseded.add(name); }
    superseded.delete(current);
  }
  return superseded;
}
