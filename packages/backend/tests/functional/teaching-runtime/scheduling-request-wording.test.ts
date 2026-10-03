import { describe, expect, it } from 'vitest';
import { assessTeachingRequest } from '../../../src/app/teaching-runtime/teaching-request-policy.js';

describe('scheduling a dated course alongside a balance query', () => {
  it.each([
    '为林云舒安排2026年10月11日北京时间14:00至16:00的一对一课程。请生成待确认卡，同时核对当前剩余课时。',
    '给许星澜安排2026年10月11日下午14:00至16:00的一对一课程，查看当前课时余额。',
    '为林云舒准备2026年10月11日北京时间14:00至16:00的一对一课程，同时核对缴费记录。',
  ])('keeps the explicitly requested course proposal available: %s', message => {
    expect(assessTeachingRequest(message).writes).toContain('scheduling.prepare');
  });

  it.each([
    '不要为林云舒安排2026年10月11日北京时间14:00至16:00的一对一课程。',
    '看看林云舒已经安排2026年10月11日北京时间14:00至16:00的课程。',
    '家长说“为林云舒安排2026年10月11日北京时间14:00至16:00的课程”。',
  ])('does not admit a course proposal from denial, a query or quoted material: %s', message => {
    expect(assessTeachingRequest(message).writes).not.toContain('scheduling.prepare');
  });
});
