/** The current ledger has no operation that automatically settles existing debt. */
export function avoidUnsupportedDebtSettlement(reply: string): string {
  const pattern = /(?:欠费|欠款)(?:可以|可|能|会|将)(?:通过|由|用|依靠)?[^。！？\n]{0,16}(?:登记|记录)[^。！？\n]{0,16}(?:缴费|交费|付款|收款)[^。！？\n]{0,12}(?:结清|冲销|销账)/u;
  if (!pattern.test(reply)) return reply;
  return '当前平台没有欠费自动结清功能；登记缴费不会自动改变已有欠费记录。请按老师的明确要求手动调整相关数据。';
}
