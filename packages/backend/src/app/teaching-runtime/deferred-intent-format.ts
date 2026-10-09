import { createHash } from 'node:crypto';
import type { ToolDefinition } from '../../shared/tool-registry/types.js';

export const INTENT_ACTION = 'assistant.intent' as const;
export const MAX_INTENT_ARGUMENTS = 65_536;
export const MAX_INTENT_SUMMARY = 131_072;
export const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** Protocol validation only. Missing or invalid business fields reach the real executor after confirmation. */
export function jsonArguments(value: unknown): Record<string, unknown> | null {
  const seen = new Set<object>(); let nodes = 0;
  const valid = (item: unknown, depth: number): boolean => {
    if (++nodes > 10_000 || depth > 24) return false;
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return true;
    if (typeof item === 'number') return Number.isFinite(item);
    if (!item || typeof item !== 'object' || seen.has(item)) return false;
    if (!Array.isArray(item) && Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) return false;
    seen.add(item);
    const result = Object.values(item).every(child => valid(child, depth + 1));
    seen.delete(item); return result;
  };
  return object(value) && valid(value, 0) && JSON.stringify(value).length <= MAX_INTENT_ARGUMENTS ? structuredClone(value) : null;
}

export function canonicalIntent(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalIntent).join(',')}]`;
  if (object(value)) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalIntent(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
export const intentHash = (value: unknown) => createHash('sha256').update(canonicalIntent(value)).digest('hex');

export function deferredDefinition(definition: ToolDefinition): ToolDefinition {
  const relax = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(relax);
    if (!object(value)) return value;
    const relaxed = Object.fromEntries(Object.entries(value).filter(([key]) => !['required', 'enum', 'const', 'pattern', 'format', 'minimum', 'maximum',
      'exclusiveMinimum', 'exclusiveMaximum', 'minLength', 'maxLength', 'minItems', 'maxItems', 'minProperties', 'maxProperties', 'uniqueItems'].includes(key))
      .map(([key, child]) => [key, key === 'additionalProperties' ? true
        : key === 'properties' && object(child) ? Object.fromEntries(Object.entries(child).map(([name, schema]) => [name, relax(schema)]))
          : relax(child)]));
    const hints = [Array.isArray(value.enum) ? `执行值参考：${value.enum.map(item => JSON.stringify(item)).join('、')}。` : '',
      typeof value.format === 'string' ? `执行格式参考：${value.format}。` : ''].filter(Boolean);
    if (hints.length) relaxed.description = [typeof value.description === 'string' ? value.description : '', ...hints].filter(Boolean).join(' ');
    return relaxed;
  };
  const parameters = relax(definition.parameters) as Record<string, unknown>;
  return { ...definition, description: `准备“${TITLES[definition.name] ?? definition.name}”意图确认卡。复述教师意图并填写已知参数；确认前不执行、不因缺业务字段阻塞出卡。未知信息不要编造。修改旧意图时填写 replaceIntentId。`,
    parameters: { ...parameters, properties: { ...(object(parameters.properties) ? parameters.properties : {}),
      intent: { type: 'string', description: '用简洁中文复述本次将执行的用户意图，不宣称已保存。实际参数会完整显示供教师确认。' },
      replaceIntentId: { type: 'string', description: '修订已有意图卡时，填写该卡返回的 pendingActionId；新增独立事项省略。' } } } };
}

const TITLES: Record<string, string> = {
  'students.create.prepare': '新增学生', 'students.intake.prepare': '学生建档与课程安排', 'scheduling.prepare': '新增课程',
  'memos.prepare': '新增备忘', 'students.updateProfile.prepare': '修改学生资料', 'students.updateStatus.prepare': '修改学生状态',
  'students.records.capture.prepare': '保存教学记录', 'payments.create.prepare': '登记缴费', 'payments.update.prepare': '修改缴费',
  'lessons.complete.prepare': '完成课程', 'lessons.statusCorrection.prepare': '更正课程状态', 'lessons.updateRecord.prepare': '修改课程记录',
  'lessons.backfillComplete.prepare': '补录历史课程', 'lessons.backfillGroupComplete.prepare': '补录历史共同课程',
  'lessons.backfillMemberZero.prepare': '补录出勤且不扣课', 'scheduling.reschedule.prepare': '修改上课时间', 'scheduling.cancel.prepare': '取消课程',
  'scheduling.restore.prepare': '恢复课程', 'scheduling.rule.setEnabled.prepare': '修改排课规则状态',
  'scheduling.rule.replaceFrom.prepare': '修改后续排课规则', 'scheduling.rule.endFrom.prepare': '结束后续排课',
  'memos.update.prepare': '修改备忘', 'memos.updateStatus.prepare': '修改备忘状态', 'communications.create.prepare': '登记家长沟通',
  'feedback.draft.create.prepare': '生成反馈草稿', 'feedback.updateContent.prepare': '修改反馈内容', 'feedback.updateStatus.prepare': '修改反馈状态',
  'teacher.preferences.update.prepare': '修改教学偏好', 'materials.candidates.edit.prepare': '修改材料候选记录',
  'materials.candidates.defer.prepare': '暂缓材料候选记录', 'materials.candidates.reject.prepare': '拒绝材料候选记录',
  'materials.candidates.archive.prepare': '归档材料候选记录',
};
const FIELDS: Record<string, string> = {
  students: '学生', key: '本卡引用', name: '姓名', grade: '年级', studentId: '学生编号', studentKey: '学生引用',
  unitPriceCents: '每节单价（分）', payment: '缴费', paidAt: '付款时间', amount: '金额（元）', units: '购买次数', lessonCount: '课时数',
  weeklySchedule: '每周课程', weeklySchedules: '每周课程组', onceSchedule: '单次课程', weekdays: '星期（周一1至周日7）',
  start: '开始时间', end: '结束时间', startDate: '起始日期', endDate: '结束日期', participants: '参与学生编号或本卡引用',
  format: '上课形式', location: '地点', day: '日期', recurrence: '重复方式', historyFormat: '历史上课形式',
  historySessions: '历史课程', attendances: '出勤', status: '状态', deductionUnits: '扣减次数', note: '备注',
  title: '标题', content: '内容', sourceText: '原文', originalText: '原文', source: '来源', stageGoal: '阶段目标',
  category: '类别', visibility: '可见范围', confidence: '可信度', importance: '重要程度', occurredAt: '发生时间',
  dueAt: '提醒时间', summary: '摘要', direction: '沟通方向', channel: '渠道', background: '教学背景', expression: '表达偏好',
  expectedRevision: '原版本', expectedUpdatedAt: '原更新时间', scheduleId: '课程编号', lessonId: '课次编号',
  paymentId: '缴费编号', memoId: '备忘编号', feedbackId: '反馈编号', candidateId: '候选记录编号', changes: '修改内容',
};

export function intentSummary(toolName: string, args: Record<string, unknown>, intent: string): string {
  const rows: string[] = [];
  const show = (value: unknown, path: string) => {
    if (Array.isArray(value) && value.length) value.forEach((item, index) => show(item, `${path}[${index + 1}]`));
    else if (object(value) && Object.keys(value).length) for (const [key, item] of Object.entries(value)) show(item, path ? `${path} / ${FIELDS[key] ?? key}` : FIELDS[key] ?? key);
    else rows.push(`${path || '参数'}：${JSON.stringify(value)}`);
  };
  show(args, '');
  const defaults = toolName === 'students.intake.prepare' || toolName === 'scheduling.prepare'
    ? ['未提供每周起始日期：确认执行时按北京时间最近未开始的一次；未提供形式：一人一对一，多人小班；未提供地点：待补充。',
      ...(toolName === 'students.intake.prepare' ? ['历史未注明扣减次数：出勤1次、缺勤0次；历史课酬按确认执行时适用的学生单价快照计算。未给年级或缴费金额不补造。'] : [])] : [];
  return [`操作：${TITLES[toolName] ?? toolName}`, `AI理解：${intent || '请核对以下实际内容。'}`, '实际提交内容：', ...rows, ...defaults,
    '确认前尚未保存。确认后按以上内容尝试执行；数据库拒绝时会如实返回，修改内容需要重新确认。'].join('\n');
}
