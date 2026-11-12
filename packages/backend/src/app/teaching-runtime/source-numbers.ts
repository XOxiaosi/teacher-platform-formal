/** Parse explicit numeric words only; never infer prices or amounts from context. */
export function sourceNumber(text: string): number | undefined {
  if (/^\d+(?:\.\d+)?$/u.test(text)) return Number(text);
  const digits: Record<string, number> = {零:0,〇:0,一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9};
  const units: Record<string, number> = {十:10,百:100,千:1000,万:10000,亿:100000000};
  const [integer, fraction] = text.split('点');
  if (text.split('点').length > 2 || fraction !== undefined && (!fraction || [...fraction].some(c => digits[c] === undefined))) return undefined;
  if (!integer || [...integer].some(c => digits[c] === undefined && units[c] === undefined)) return undefined;
  if (![...integer].some(c=>units[c] !== undefined)) return Number([...integer].map(c=>digits[c]).join('') + (fraction ? `.${[...fraction].map(c=>digits[c]).join('')}` : ''));
  // “两千五” has an omitted place value; ask rather than silently store 2005/2500.
  if (/[百千万亿][一二两三四五六七八九]$/u.test(integer)) return undefined;
  let total = 0, section = 0, digit = 0;
  for (const c of integer) {
    if (digits[c] !== undefined) digit = digits[c];
    else if (units[c] < 10000) { section += (digit || 1) * units[c]; digit = 0; }
    else { total += (section + digit) * units[c]; section = 0; digit = 0; }
  }
  if (fraction !== undefined && (!fraction || [...fraction].some(c => digits[c] === undefined))) return undefined;
  return total + section + digit + (fraction ? Number(`0.${[...fraction].map(c=>digits[c]).join('')}`) : 0);
}
export const NUMBER_WORD = '[0-9零〇一二两三四五六七八九十百千万亿点]+(?:\\.[0-9]+)?';
export function hasSourceNumber(text: string, value: unknown) {
  return typeof value === 'number' && [...text.matchAll(new RegExp(NUMBER_WORD, 'gu'))].some(m=>sourceNumber(m[0]) === value);
}
export function hasSourceAmount(text: string, value: unknown) {
  const pattern = new RegExp(`(?:交|缴|付|收)(?:了|来|过)?\\s*(${NUMBER_WORD})|(${NUMBER_WORD})\\s*(?:元|块)`, 'gu');
  return typeof value === 'number' && [...text.matchAll(pattern)].some(m=>sourceNumber(m[1] ?? m[2]) === value);
}
export function hasSourcePrice(text: string, value: unknown) {
  const match = text.match(new RegExp(`(?:每节|每课|单价|课时费|一节)[^0-9零〇一二两三四五六七八九十百千万亿点]{0,8}(${NUMBER_WORD})`, 'u'));
  return !!match && sourceNumber(match[1]) === value;
}
