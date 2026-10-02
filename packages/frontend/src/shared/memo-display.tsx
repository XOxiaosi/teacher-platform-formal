import { useState } from 'react';
import { Button } from '@/components/ui/button';

export { isTeacherMemo } from './memo-visibility';

export function MemoText({ text, limit = 120 }: { text: string; limit?: number }) {
  const [expanded, setExpanded] = useState(false);
  const characters = Array.from(text);
  const long = characters.length > limit;
  return <div className="memo-content"><p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{long && !expanded ? `${characters.slice(0, limit).join('')}…` : text}</p>
    {long && <Button type="button" variant="link" size="sm" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? '收起内容' : '展开全文'}</Button>}
  </div>;
}
