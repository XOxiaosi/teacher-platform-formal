import { intakeBeforeDisplay, intakeReceiptDisplay, intakeSummaryDisplay } from './intake-summary-display';
import type { AgentTurnDto, ConfirmationStatus, ConfirmationTurnDto, ObjectReferenceDto } from '../../api/conversations';
import type { PresentationDocument } from '@teacher-platform/contracts';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';
import { CheckCircle2, FileCheck2, Pencil } from 'lucide-react';
import { confirmationDestination, isConfirmableActionName } from './confirmation-actions';
import { isGroupBackfillCard } from './business-outcomes';
import katex from 'katex';
import 'katex/dist/katex.min.css';

const PENDING_INTENT_INSTRUCTIONS = '\n尚未保存。请核对后确认；修改内容后需重新确认。';

function savedIntentSummary(summary: string) {
  return summary.endsWith(PENDING_INTENT_INSTRUCTIONS) ? summary.slice(0, -PENDING_INTENT_INSTRUCTIONS.length) : summary;
}

function collapseRepeatedBlocks(content: string): string {
  const normalized = content.replace(/\r\n/g, '\n');
  const generatedStarts = [...normalized.matchAll(/(?:已查询完毕|查完了|核对结果如下|结论：这两位目前不在系统里)/g)].map(match => match.index ?? -1).filter(index => index >= 0);
  if (generatedStarts.length >= 2 && generatedStarts[1]! - generatedStarts[0]! > 200) {
    return `${normalized.slice(0, generatedStarts[1]).trim()}\n\n（重复结果已折叠，以上结论保留一次。）`;
  }
  const duplicateMarkers = ['已查询完毕，说明如下。', '查完了，先说结论：', '核对结果如下（均为只读查询）：', '结论：这两位目前不在系统里，我也无法把他们录入。'];
  for (const marker of duplicateMarkers) {
    const first = content.indexOf(marker);
    const second = first < 0 ? -1 : content.indexOf(marker, first + marker.length);
    if (second > first) return `${content.slice(0, second).trim()}\n\n（重复结果已折叠，以上结论保留一次。）`;
  }
  const blocks = content.split(/\n{2,}/);
  for (let size = Math.floor(blocks.length / 2); size >= 2; size -= 1) {
    const first = blocks.slice(0, size).join('\n\n');
    const second = blocks.slice(size, size * 2).join('\n\n');
    if (first && first === second) return [...blocks.slice(0, size), ...blocks.slice(size * 2)].join('\n\n');
  }
  return content;
}

function inlineText(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`|\$\$[\s\S]*?\$\$|\$[^$\n]+\$|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\])/g).filter(Boolean).map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**')) return <strong key={index}>{part.slice(2, -2)}</strong>;
    if (part.startsWith('`') && part.endsWith('`')) return <code key={index}>{part.slice(1, -1)}</code>;
    if ((part.startsWith('$') && part.endsWith('$')) || (part.startsWith('\\(') && part.endsWith('\\)')) || (part.startsWith('\\[') && part.endsWith('\\]'))) {
      const displayMode = part.startsWith('$$') || part.startsWith('\\[');
      const delimiter = part.startsWith('\\') || displayMode ? 2 : 1;
      try { return <span key={index} className="teaching-math" dangerouslySetInnerHTML={{ __html: katex.renderToString(part.slice(delimiter, -delimiter), { displayMode, throwOnError: false, trust: false, strict: 'ignore', maxExpand: 1000, maxSize: 10 }) }} />; }
      catch { return <span key={index}>{part}</span>; }
    }
    return <span key={index}>{part}</span>;
  });
}

export function MarkdownContent({ content, collapseDuplicates = true }: { content: string; collapseDuplicates?: boolean }) {
  const lines = (collapseDuplicates ? collapseRepeatedBlocks(content) : content).split('\n');
  const blocks: ReactNode[] = [];
  for (let index = 0; index < lines.length;) {
    const line = lines[index]?.trimEnd() ?? '';
    if (!line.trim()) { index += 1; continue; }
    const heading = line.match(/^(#{2,4})\s+(.+)$/);
    if (heading) { blocks.push(heading[1].length === 2 ? <h3 key={index}>{inlineText(heading[2])}</h3> : <h4 key={index}>{inlineText(heading[2])}</h4>); index += 1; continue; }
    if (/^[-*]\s+/.test(line)) {
      const items: React.ReactNode[] = [];
      while (index < lines.length && /^[-*]\s+/.test(lines[index]?.trim() ?? '')) {
        items.push(<li key={index}>{inlineText((lines[index] ?? '').trim().replace(/^[-*]\s+/, ''))}</li>); index += 1;
      }
      blocks.push(<ul key={`list-${index}`}>{items}</ul>); continue;
    }
    if (line.includes('|') && lines[index + 1]?.includes('|') && /^\s*\|?\s*:?-{2,}/.test(lines[index + 1] ?? '')) {
      const parseRow = (value: string) => value.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim());
      const headers = parseRow(line); index += 2;
      const rows: string[][] = [];
      while (index < lines.length && lines[index]?.includes('|') && lines[index]?.trim()) { rows.push(parseRow(lines[index] ?? '')); index += 1; }
      blocks.push(<table key={`table-${index}`}><thead><tr>{headers.map((header, cellIndex) => <th key={cellIndex}>{inlineText(header)}</th>)}</tr></thead><tbody>{rows.map((row, rowIndex) => <tr key={rowIndex}>{headers.map((_, cellIndex) => <td key={cellIndex}>{inlineText(row[cellIndex] ?? '')}</td>)}</tr>)}</tbody></table>); continue;
    }
    const paragraph: string[] = [line]; index += 1;
    while (index < lines.length && lines[index]?.trim() && !/^#{2,4}\s+/.test(lines[index] ?? '') && !/^[-*]\s+/.test(lines[index] ?? '')) { paragraph.push((lines[index] ?? '').trimEnd()); index += 1; }
    blocks.push(<p key={index}>{inlineText(paragraph.join('\n'))}</p>);
  }
  return <div className="assistant-markdown">{blocks}</div>;
}

function References({ references, studentLinkLabel = false }: { references: ObjectReferenceDto[]; studentLinkLabel?: boolean }) {
  const referenceTargets: Record<string, { href: (id: string) => string; fallbackLabel: string }> = {
    Student: { href: id => `#/students/${encodeURIComponent(id)}`, fallbackLabel: '查看学生资料' },
    Schedule: { href: () => '#/schedules', fallbackLabel: '查看课表' },
    Lesson: { href: () => '#/schedules', fallbackLabel: '查看课程安排' },
    Payment: { href: () => '#/finance', fallbackLabel: '查看缴费记录' },
    Memo: { href: () => '#/today', fallbackLabel: '查看待办' },
    ParentFeedback: { href: () => '#/feedback', fallbackLabel: '查看家长反馈' },
  };
  const sensitiveLabel = (label: string, id: string) => Boolean(id.trim()) && label.includes(id)
    || /\b(?:[a-f\d]{32,}|eyJ[a-z\d_-]+\.[a-z\d_-]+\.[a-z\d_-]+)\b/i.test(label)
    || /\b(?:api[-_ ]?key|secret|token|bearer)\s*[:=]\s*\S+/i.test(label);
  return <ul className="assistant-references">{references.map(reference => <li key={`${reference.type}:${reference.id}`}>
    {(() => {
      const referenceType = String(reference.type);
      const target = Object.hasOwn(referenceTargets, referenceType) ? referenceTargets[referenceType] : undefined;
      const label = sensitiveLabel(reference.label, reference.id) ? target?.fallbackLabel ?? '查看相关资料' : reference.label;
      const visibleLabel = studentLinkLabel && reference.type === 'Student' ? '查看学生' : label;
      return target ? <a href={target.href(reference.id)}>{visibleLabel}</a> : <span>{visibleLabel}</span>;
    })()}
  </li>)}</ul>;
}
function Presentation({ document, showSummary = true }: { document: PresentationDocument; showSummary?: boolean }) {
  return <div className="assistant-presentation">{document.title && <h3>{document.title}</h3>}{showSummary && <MarkdownContent content={document.summary} />}
    {document.sections.map(section => <section key={section.id}>
      {section.heading && <h4>{section.heading}</h4>}
      {section.kind === 'text' && <p>{section.text}</p>}
      {section.kind === 'facts' && <dl>{section.items.map((item, index) => <div key={index}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}</dl>}
      {section.kind === 'list' && <ul>{section.items.map(item => <li key={item.id}>{item.label}{item.detail && <p>{item.detail}</p>}</li>)}</ul>}
    </section>)}
  </div>;
}
interface ConfirmationActionProps {
  status?: ConfirmationStatus;
  busy?: boolean;
  waitingForUpdate?: boolean;
  error?: string;
  receipt?: string;
  modifying?: boolean;
  cancelling?: boolean;
  onConfirm?: () => void;
  onModify?: () => void;
  onCancel?: () => void;
}

function confirmationIsExpired(turn: ConfirmationTurnDto): boolean {
  const expiresAt = Date.parse(turn.expiresAt);
  return !Number.isFinite(expiresAt) || expiresAt <= Date.now();
}

function ConfirmationContent({ turn, action, testOnlyMode = false, demoMode = false }: { turn: ConfirmationTurnDto; action?: ConfirmationActionProps; testOnlyMode?: boolean; demoMode?: boolean }) {
  const status = action?.status ?? turn.status;
  const isConfirmableAction = isConfirmableActionName(turn.actionName);
  const cannotVerifyTestOnlyResult = testOnlyMode && isConfirmableAction;
  const eligible = !cannotVerifyTestOnlyResult && isConfirmableAction && status === 'pending' && Boolean(turn.actionToken) && !confirmationIsExpired(turn);
  const saved = !cannotVerifyTestOnlyResult && status === 'consumed' && isConfirmableAction;
  const cancelled = !cannotVerifyTestOnlyResult && status === 'cancelled' && isConfirmableAction;
  const intake = turn.actionName === 'students.intake';
  const batch = turn.actionName === 'assistant.batch';
  const intent = turn.actionName === 'assistant.intent';
  const destination = confirmationDestination(turn);
  const beforeSummary = intake ? intakeBeforeDisplay(turn.beforeSummary) : turn.beforeSummary;
  const description = cannotVerifyTestOnlyResult ? '当前教学 AI 未启用正式服务，无法核实此项变更是否已保存。请在课表或相关资料中确认实际状态。' : demoMode ? '演示确认仅改变本页状态，不写入正式资料。' : null;
  if (turn.presentationStyle === 'text' || /^(?:memos|students)\./u.test(turn.actionName)) {
    const complete = intake ? intakeSummaryDisplay(turn.afterSummary) : turn.afterSummary;
    const noteStart = complete.indexOf('核对附注（系统定位信息）：');
    const noteEnd = complete.lastIndexOf('\n尚未保存。');
    const hasNote = noteStart >= 0 && noteEnd > noteStart;
    const note = hasNote ? complete.slice(noteStart, noteEnd) : '';
    const body = hasNote ? `${complete.slice(0, noteStart)}${complete.slice(noteEnd)}` : complete;
    const summary = (saved ? savedIntentSummary(body) : body)
      .replace(/^(?:#{2,4}\s+|[-*]\s+)/gmu, '').replace(/\n+/gu, '；').replace(/；\s*；/gu, '；');
    const receipt = action?.receipt && intake ? intakeReceiptDisplay(action.receipt) : action?.receipt;
    return <div className="assistant-confirmation-text" aria-label="操作确认">
      <p>{description || (saved ? receipt || `${intake ? '本次完整安排已保存。' : '已保存：'}${summary}` : cancelled ? '该操作已取消。不会写入资料。' : summary)} {saved && destination && <a href={destination.href}>{destination.label}</a>}</p>
      {note && <details><summary>核对附注</summary><p style={{ whiteSpace: 'pre-wrap' }}>{note}</p></details>}
      {eligible && <p className="assistant-confirmation-text-actions">
        <button type="button" disabled={action?.busy} onClick={action?.onConfirm}>{action?.busy && !action.cancelling && !action.modifying ? '正在保存…' : '确认'}</button>
        <button type="button" disabled={action?.busy || action?.modifying} onClick={action?.onModify}>修改</button>
        {action?.onCancel && <button type="button" disabled={action.busy || action.modifying} onClick={action.onCancel}>{action.cancelling ? '正在取消…' : '取消'}</button>}
      </p>}
      {action?.error && <p role="alert">{action.error}</p>}
      {!cannotVerifyTestOnlyResult && !eligible && !saved && !cancelled && <p>{confirmationIsExpired(turn) ? '这项确认已过期，请重新核对后提出。' : '这项变更暂时无法确认，请重新提出要求。'}</p>}
    </div>;
  }
  const afterSummary = intent && saved ? savedIntentSummary(turn.afterSummary) : turn.afterSummary;
  const reviewTitle = isGroupBackfillCard(turn) ? '核对补录'
    : intent ? '确认执行意图' : intake ? '确认本次完整安排' : batch ? '确认以下安排' : '确认变更';
  return <Card className="assistant-confirmation"><CardContent>
    <div className="assistant-confirmation-heading"><span className="assistant-confirmation-icon">{saved ? <CheckCircle2 size={17} /> : <FileCheck2 size={17} />}</span><div><h3>{cannotVerifyTestOnlyResult ? '无法核实保存状态' : eligible ? demoMode ? '演示确认' : reviewTitle : saved ? demoMode ? '演示已确认' : intent ? '操作已完成' : '变更已保存' : '变更记录'}</h3>{description && <p>{description}</p>}</div></div>
    {beforeSummary && <p className="assistant-change-before">原有内容：{beforeSummary}</p>}
    {intent ? <div className="assistant-intake-details" aria-label="本次执行意图与内容"><p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{afterSummary}</p></div>
      : intake || batch ? <div className="assistant-intake-details" aria-label={batch ? "本次安排明细" : "完整安排明细"}><MarkdownContent content={intake ? intakeSummaryDisplay(turn.afterSummary) : turn.afterSummary} collapseDuplicates={false} /></div>
      : <p className="assistant-change-after"><span>拟调整为</span>{turn.afterSummary}</p>}
    {eligible && action?.waitingForUpdate && <p role="status">正在处理你刚发的消息，等更新后再核对。</p>}
    {eligible && !action?.waitingForUpdate && <div className="assistant-confirmation-actions">
      {demoMode && <p>这是演示数据，不会写入资料。</p>}
      {action?.error && <p role="alert">{action.error}</p>}
      <div><Button type="button" disabled={action?.busy} onClick={action?.onConfirm}><CheckCircle2 size={16} />{action?.busy && !action?.cancelling && !action?.modifying ? demoMode ? '正在演示确认…' : intent ? '正在执行…' : '正在保存…' : demoMode ? '演示确认' : intent ? '确认并执行' : intake || batch ? '确认全部保存' : '确认'}</Button>
      <Button type="button" variant="ghost" disabled={action?.busy || action?.modifying} onClick={action?.onModify}><Pencil size={16} />{action?.busy && action?.modifying ? '正在修改…' : '修改'}</Button>
      {action?.onCancel && <Button type="button" variant="ghost" disabled={action.busy || action.modifying} onClick={action.onCancel}>{action.cancelling ? '正在取消…' : '取消'}</Button>}</div>
    </div>}
    {saved && <p>{demoMode ? '演示已确认，未写入正式资料。' : <>{(action?.receipt ? intake ? intakeReceiptDisplay(action.receipt) : action.receipt : undefined) || (intent ? '已按确认意图执行，请核对操作结果。' : intake ? '本次完整安排已保存。' : `已保存：${turn.afterSummary}`)} {destination && <a href={destination.href}>{destination.label}</a>}</>}</p>}
    {cancelled && <p>该操作已取消。不会写入资料。</p>}
    {!cannotVerifyTestOnlyResult && !eligible && !saved && !cancelled && <p>{confirmationIsExpired(turn) ? '这项确认已过期，请重新核对后提出。' : '这项变更暂时无法确认，请重新提出要求。'}</p>}
  </CardContent></Card>;
}

export function TurnContent({ turn, confirmation, testOnlyMode = false, demoMode = false }: { turn: AgentTurnDto; confirmation?: ConfirmationActionProps; testOnlyMode?: boolean; demoMode?: boolean }) {
  if (turn.kind === 'tool' && (turn.status !== 'success' || turn.eventKind === 'task_state' || (turn.toolName.endsWith('.prepare') && turn.eventKind !== 'agent_auto_save_result')
    || (!['create', 'update', 'delete'].includes(turn.sideEffect) && !['pending_action_confirmation_result', 'agent_auto_save_result'].includes(turn.eventKind ?? '')))) return null;
  const resultSummary = turn.kind === 'tool' ? (turn.eventKind === 'pending_action_confirmation_result' ? intakeReceiptDisplay(turn.resultSummary?.trim() ?? '') : turn.resultSummary?.trim()) : null;
  const resultIsInternal = resultSummary && /^(?:\{|\[\s*[\[{"\d\]]|```|工具(?:返回|调用)|tool[_ .-]?(?:result|call)\b)/i.test(resultSummary);
  const presentation = turn.kind === 'assistant' ? turn.presentation : undefined;
  const presentationSummaryIsTurnContent = turn.kind === 'assistant' && presentation
    ? presentation.summary.trim() === turn.content.trim()
    : false;
  return <article className={`assistant-turn assistant-turn-${turn.kind}`}>
    {(turn.kind === 'user' || turn.kind === 'assistant') && (turn.kind === 'assistant' ? <MarkdownContent content={turn.content} /> : <p>{turn.content}</p>)}
    {turn.kind === 'assistant' && <>{presentation && <><Separator className="assistant-turn-separator" /><Presentation document={presentation} showSummary={!presentationSummaryIsTurnContent} /></>}<References references={turn.references} /></>}
    {turn.kind === 'tool' && (resultSummary || turn.references.length > 0) && <div className="assistant-business-result" aria-label="操作结果">{resultSummary && <p>{resultIsInternal ? '操作已完成，请查看相关资料核对结果。' : resultSummary}</p>}<References references={turn.references} studentLinkLabel /></div>}
    {turn.kind === 'error' && <p className="assistant-turn-note" role="status">{['查询步骤失败', '任务执行失败'].includes(turn.error.message) ? '本次有操作未完成，请核对已有结果后补充信息。' : `本次有操作未完成：${turn.error.message}`}</p>}
    {turn.kind === 'confirmation' && <ConfirmationContent turn={turn} action={confirmation} testOnlyMode={testOnlyMode} demoMode={demoMode} />}
  </article>;
}
