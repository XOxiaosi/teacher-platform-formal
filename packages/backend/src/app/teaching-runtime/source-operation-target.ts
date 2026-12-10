import type { Prisma } from '@prisma/client';
import { decryptFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import { object } from './deferred-intent-format.js';

export interface SourceOperationTarget { names: string[]; otherNames: string[] }

/** Resolve the actual subject inside the same tenant transaction as the write. */
export async function sourceOperationTarget(db: Prisma.TransactionClient, cipher: FieldCipher, teacherId: string,
  args: unknown): Promise<SourceOperationTarget | undefined> {
  if (!object(args)) return;
  const ids = new Set<string>();
  if (typeof args.studentId === 'string') ids.add(args.studentId);
  // The legacy complete tool calls a schedule ID lessonId.
  const scheduleId = args.scheduleId ?? args.lessonId;
  if (typeof scheduleId === 'string') {
    const schedule = await db.schedule.findFirst({ where: { teacherId, id: scheduleId }, select: { participants: { select: { studentId: true } } } });
    schedule?.participants.forEach(row => ids.add(row.studentId));
  }
  if (!ids.size) return;
  const rows = await db.student.findMany({ where: { teacherId }, select: { id: true, name: true } });
  const names = rows.map(row => ({ ...row, name: decryptFieldValue(cipher, row.name) }));
  const targets = names.filter(row => ids.has(row.id));
  // Unknown/foreign subjects remain subject to the existing ownership checks.
  if (targets.length !== ids.size) return;
  return { names: targets.map(row => row.name), otherNames: names.filter(row => !ids.has(row.id)).map(row => row.name) };
}

/** Clauses about another named student cannot supply permission or numbers.
 * A subjectless following clause stays with its preceding explicit subject. */
export function operationSource(source: string, target?: SourceOperationTarget): string {
  if (!target?.names.length) return source;
  const clauses = source.split(/[，。；;\n]|,(?!\d{3}\b)/u);
  const mentioned = [...target.names, ...target.otherNames].filter(name => name && source.includes(name));
  if (!mentioned.length) return source;
  if (target.names.some(name => !source.includes(name))) return '';
  let selected = false;
  return clauses.filter(clause => {
    const own = target.names.some(name => clause.includes(name));
    const other = target.otherNames.some(name => clause.includes(name) && !target.names.some(ownName => ownName.includes(name)));
    if (own || other) selected = own;
    // Mixed subjects in a clause retain all constraints; ambiguity stays blocked.
    return selected;
  }).join('，');
}
