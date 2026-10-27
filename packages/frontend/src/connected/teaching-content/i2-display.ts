export function i2QuestionType(type: string) {
  return ({ single: '单选题', multiple: '多选题', fill: '填空题', written: '解答题' } as Record<string, string>)[type] ?? type;
}
