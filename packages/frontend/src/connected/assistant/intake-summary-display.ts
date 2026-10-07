/** Compatibility for the exact server-generated intake templates stored before UI-016.
 * User notes and other business prose are deliberately left unchanged. */
export function intakeSummaryDisplay(summary: string): string {
  let inNote = false;
  return summary.split('\n').flatMap(line => {
    if (line.startsWith('备注：')) inNote = true;
    if (inNote) return [line];
    if (line === '确认后一次保存以下安排；任一步失败整批不保存。') return [];
    if (/^[^（\n]+（[^）\n]+）：(?:新建档案|复用现有档案（ID [^）]+）)；/.test(line)) {
      return [line.replace(/：(新建档案|复用现有档案（ID [^）]+）)；/, (_, label: string) => label === '新建档案' ? ' · ' : ' · 已有档案；')
        .replace(/剩余 (-?\d+(?:\.\d+)?) → (-?\d+(?:\.\d+)?) 次。$/, (value, before: string, after: string) => before === after ? '' : value)
        .replace(/[；· ]+$/, '')];
    }
    if (/^(?:新增|复用)(?:周课|一次课)：\d{4}-\d{2}-\d{2}/.test(line)) {
      return [line.replace('，无结束日期', '').replace(/；待补充(?=，排课不扣次。$)/, '').replace(/，排课不扣次。$/, '')];
    }
    return [line];
  }).join('\n').replace(/^\n+/, '');
}

export function intakeBeforeDisplay(summary: string | null): string | null {
  return summary === '尚未执行本次安排；当前学生、付款和课次均保持原状' ? null : summary;
}

/** Only rewrites the legacy server receipt, never an assistant's free-form answer. */
export function intakeReceiptDisplay(summary: string): string {
  const match = /^全部安排已一次保存。(.+)。相同付款、周课和已完成历史未重复写入。$/.exec(summary);
  if (!match) return summary;
  const rows = match[1].split('；');
  if (!rows.every(row => /^.+：已购-?\d+(?:\.\d+)?次，已扣-?\d+(?:\.\d+)?次，剩余-?\d+(?:\.\d+)?次$/.test(row))) return summary;
  const meaningful = rows.filter(row => !/：已购0次，已扣0次，剩余0次$/.test(row));
  return `安排已保存。${meaningful.length ? `${meaningful.join('；')}。` : ''}`;
}
