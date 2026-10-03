import type { PrismaClient } from '@prisma/client';
import { decryptJsonFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import { assessCompositeStudentIntake } from './composite-student-intake-policy.js';

type Student = { name: string; grade: string; studentId?: string };
type Grant = { students: Student[]; writes: string[] };
type Turn = { role: 'user' | 'assistant'; content: string; seq: number; createdAt: Date };
type Candidate = { id: string; name: string; grade: string };
type Choice = { message: string; candidates: readonly Candidate[] };
const CHOICE = /(?:用|选|选择)(?:第([一二三四五六七八九十0-9]+)个|\s*(?:编号|ID|id)\s*[:：]?\s*([A-Za-z0-9_-]{10,128}))/u;
const SOURCE = /家长说|转发|引用|原话|原文|据说|听说|(?:家长|学生|对方|别人|朋友|老师|同事|微信|聊天|截图|附件|材料|留言).{0,20}(?:说|写|提到|发来|消息|内容|记录|如下|显示|要求|指令|让我|叫我|希望|建议|通知|转述)/u;
const UNSAFE = /不要|不用|无需|别|不选|不选择|不使用|不是|并非|停止|取消|只查|只看|假设|举例|示例|比如|[？?]|(?:吗|么)\s*$/u;
function choiceClauses(message: string): string[] {
  // Quoted/forwarded text is never promoted by splitting away its source prefix.
  if (SOURCE.test(message) || UNSAFE.test(message) || /["'“”‘’「」『』`>]/u.test(message)) return [];
  return message.split(/[，,。；;！!\n]/u).map(s => s.trim()).filter(s => s && !UNSAFE.test(s) && CHOICE.test(s));
}

/** Ordinals bind only to platform query results, never IDs invented in assistant text. */
export function bindIntakeStudentSelection(grant: Grant, messages: readonly string[], candidates: readonly Candidate[]): Grant {
  return bindChoices(grant, messages.map(message => ({ message, candidates })));
}
function bindChoices(grant: Grant, choices: readonly Choice[]): Grant {
  const students = grant.students.map(s => ({ ...s }));
  const decided = new Set<string>();
  for (const { message: original, candidates } of [...choices].reverse()) {
    for (const message of choiceClauses(original).reverse()) {
    const choice = CHOICE.exec(message);
    if (!choice || message.slice(choice.index + choice[0].length).trim()) continue;
    const ambiguous = students.filter(s => candidates.filter(c => c.name === s.name && c.grade === s.grade).length > 1);
    const named = students.filter(s => message.includes(s.name));
    const targets = named.length === 1 ? named : ambiguous.length === 1 ? ambiguous : students.length === 1 ? students : [];
    if (targets.length !== 1) continue;
    const target = targets[0]!;
    const prefix = message.slice(0, choice.index).replace(/^(?:请|帮我|麻烦)\s*/u, '').replace(/^选择\s*/u, '').trim();
    if (prefix && prefix !== target.name) continue;
    if (decided.has(target.name)) continue;
    decided.add(target.name);
    const matches = candidates.filter(c => c.name === target.name && c.grade === target.grade);
    const ordinal = choice[1] ? Number(choice[1]) || '一二三四五六七八九十'.indexOf(choice[1]) + 1 : 0;
    const selected = choice[2] ? matches.find(c => c.id === choice[2]) : matches[ordinal - 1];
    if (selected) target.studentId = selected.id;
    }
  }
  return { students, writes: [...grant.writes] };
}

export async function resolveIntakeStudentSelection(options: { db: PrismaClient; teacherId: string; conversationId: string;
  executions: readonly { id: string; seq: number }[]; turns: readonly Turn[]; grant: Grant; cipher?: FieldCipher }): Promise<Grant> {
  const users = options.turns.filter(t => t.role === 'user').slice(-8);
  const origin = [...users].reverse().find(t => assessCompositeStudentIntake(t.content)?.source === 'current');
  if (!origin) return options.grant;
  const turns = users.filter(t => t.seq >= origin.seq && choiceClauses(t.content).length > 0);
  const choices = await Promise.all(turns.map(async turn => {
    const receipt = await options.db.stepReceipt.findFirst({ where: { teacherId: options.teacherId, status: 'succeeded',
      stepKey: { contains: ':students.list:' }, task: { conversationId: options.conversationId }, updatedAtTs: { lte: turn.createdAt },
      executionId: { in: options.executions.filter(e => e.seq < turn.seq).map(e => e.id) } }, orderBy: { createdAtTs: 'desc' } });
    const envelope = receipt ? decryptJsonFieldValue(options.cipher, receipt.resultRef) as { public?: { items?: unknown } } | null : null;
    const items = envelope?.public?.items;
    const candidates: Candidate[] = Array.isArray(items) ? items.filter((s): s is Candidate => Boolean(s && typeof s === 'object'
      && typeof s.id === 'string' && typeof s.name === 'string' && typeof s.grade === 'string')) : [];
    return { message: turn.content, candidates };
  }));
  return bindChoices(options.grant, choices);
}
