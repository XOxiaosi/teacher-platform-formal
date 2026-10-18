import { describe, expect, it } from 'vitest';
import { ApiError } from '../../api/client';
import { confirmationErrorText } from './confirmation-error';

describe('confirmation error explanations', () => {
  it.each([
    [401, '登录状态已失效'], [403, '当前账号无权'], [404, '已失效或不属于当前账号'],
    [400, '尚未保存'], [409, '当前内容或执行状态已变化'], [500, '尚未核实本次操作结果'],
  ])('explains HTTP %i without turning every failure into a permission error', (status, expected) => {
    const text = confirmationErrorText(new ApiError({ code: 'INTERNAL_ERROR', message: '服务端具体原因' }, status));
    expect(text).toContain(expected);
    if (status !== 401) expect(text).toContain('服务端具体原因');
  });
  it('preserves explicit validation details and does not claim a network failure rolled back', () => {
    expect(confirmationErrorText(new ApiError({ code: 'VALIDATION_ERROR', message: '年级不能为空' })))
      .toBe('尚未保存：年级不能为空。请修改意图后再确认。');
    const network = confirmationErrorText(new TypeError('Failed to fetch'));
    expect(network).toContain('尚未核实'); expect(network).not.toContain('尚未保存');
  });
});
