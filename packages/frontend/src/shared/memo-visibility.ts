/** Hide explicit machine output, without filtering ordinary teacher notes containing words such as 工具. */
export function isTeacherMemo(memo: { source?: string | null; tags?: unknown; content?: string; text?: string }): boolean {
  if (memo.source && ['daily-review', 'tool', 'tool-result', 'tool_result', 'tool-log', 'operation-log', 'system-log'].includes(memo.source)) return false;
  const tags = memo.tags && typeof memo.tags === 'object' && !Array.isArray(memo.tags) ? memo.tags as Record<string, unknown> : {};
  if (tags.visibility === 'internal' || tags.internal === true || tags.kind === 'tool_result') return false;
  const text = (memo.content ?? memo.text ?? '').trim();
  if (/^(?:\[(?:tool|debug|trace|工具返回|工具日志)\]|(?:tool_call_id|tool_result)\s*[:=])/i.test(text)) return false;
  if (text.startsWith('{')) {
    try {
      const value: unknown = JSON.parse(text);
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const record = value as Record<string, unknown>;
        if (record.role === 'tool' || Object.hasOwn(record, 'tool_call_id') || Object.hasOwn(record, 'tool_result')) return false;
      }
    } catch { /* Non-JSON teacher notes remain readable. */ }
  }
  return true;
}
