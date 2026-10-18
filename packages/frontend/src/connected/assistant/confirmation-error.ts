import { ApiError } from '../../api/client';

/** A missing receipt is not evidence that the transaction did not commit. */
export function confirmationErrorText(failure: unknown, operation: 'confirm' | 'cancel' = 'confirm'): string {
  if (!(failure instanceof ApiError)) return '尚未核实本次操作结果，请刷新核对；重复确认不会重复保存。';
  const detail = failure.error.message.replace(/[。.!！]+$/u, '');
  if (failure.status === 401) return '登录状态已失效，请重新登录后核对操作结果。';
  if (failure.status === 403 || failure.error.code === 'PERMISSION_DENIED')
    return `当前账号无权执行该操作：${detail}。请核对登录账号及操作归属。`;
  if (failure.status === 404 || failure.error.code === 'NOT_FOUND')
    return `该操作已失效或不属于当前账号：${detail}。请刷新待确认事项。`;
  if (failure.status === 409 || failure.error.code === 'VERSION_CONFLICT')
    return `当前内容或执行状态已变化：${detail}。请刷新核对已有结果，再修改或确认。`;
  if (failure.status === 400 || failure.error.code === 'VALIDATION_ERROR')
    return `尚未${operation === 'confirm' ? '保存' : '取消'}：${detail}。请修改意图后再确认。`;
  return `尚未核实本次操作结果：${detail}。请刷新核对；重复确认不会重复保存。`;
}
