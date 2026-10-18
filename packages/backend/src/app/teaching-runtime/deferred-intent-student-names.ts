import type { Prisma } from '@prisma/client';
import { decryptFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';
import { object } from './deferred-intent-format.js';

/** Resolve display names from the same tenant transaction as the frozen proposal. */
export async function intentStudentNames(client: Pick<Prisma.TransactionClient, 'student'>, cipher: FieldCipher,
  teacherId: string, args: Record<string, unknown>): Promise<Record<string, string>> {
  const ids = new Set<string>();
  const localKeys = new Set(Array.isArray(args.students) ? args.students.filter(object).map(student => student.key) : []);
  const scan = (value: unknown, key = '') => {
    if (typeof value === 'string' && (key === 'studentId' || key === 'participants' || key === 'studentKey') && !localKeys.has(value)) ids.add(value);
    else if (Array.isArray(value)) value.forEach(item => scan(item, key));
    else if (object(value)) for (const [name, item] of Object.entries(value)) scan(item, name);
  };
  scan(args);
  if (!ids.size) return {};
  const students = await client.student.findMany({ where: { teacherId, id: { in: [...ids] } }, select: { id: true, name: true, grade: true } });
  return Object.fromEntries(students.map(student => {
    const grade = decryptFieldValue(cipher, student.grade);
    return [student.id, `${decryptFieldValue(cipher, student.name)}${grade ? `（${grade}）` : ''}`];
  }));
}
