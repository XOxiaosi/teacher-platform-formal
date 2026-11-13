import type { Prisma } from '@prisma/client';
import { err, ok, validationError } from '@teacher-platform/contracts';
import { decryptFieldValue, decryptJsonFieldValue, encryptFieldValue, encryptJsonFieldValue, type FieldCipher } from '../../shared/field-encryption/index.js';

const invalid = (message: string) => err(validationError(message, 'authorization'));
export async function resolveStudentCreation(tx: Prisma.TransactionClient, cipher: FieldCipher, input: {
  teacherId: string; conversationId: string; sourceTurnId: string; source: string; args: Record<string, unknown>;
}) {
  let original = input.source;
  const choice = /取消/u.test(input.source) ? 'cancel' : /不是原来|不是同一|另一个|另一位|再来一[个位名]|再加一[个位名]|(?:是|按|作为|另[一位个]*|新增的)\s*(?:一[位个名])?新学生|新学生[，。！!\s]*$/u.test(input.source)
    || /新增|新建/u.test(input.source) && /手机\s*\d{11}|\S+班/u.test(input.source) ? 'new'
    : /同一个人|同一[位个名]学生|已有学生/u.test(input.source) ? 'same' : null;
  if (choice) {
    const row = await tx.conversationTurn.findFirst({ where: { teacherId: input.teacherId, conversationId: input.conversationId,
      eventKind: 'student_name_clarification', redactedAtTs: null, invalidatedAtTs: null }, orderBy: { createdAtTs: 'desc' } });
    const data = row && decryptJsonFieldValue(cipher, row.toolResults) as { sourceTurnId?: string; name?: string } | null;
    if (data && data.name === input.args.name && data.sourceTurnId) {
      const turn = await tx.conversationTurn.findFirst({ where: { id: data.sourceTurnId, teacherId: input.teacherId,
        conversationId: input.conversationId, role: 'user', redactedAtTs: null, invalidatedAtTs: null } });
      if (turn) original = decryptFieldValue(cipher, turn.content);
    }
    // The assistant can ask the same clarification before the create tool is invoked.
    // Bind the answer to the immediately preceding assistant question and teacher request.
    if (original === input.source && typeof input.args.name === 'string' && !input.source.includes(input.args.name)) {
      const current = await tx.conversationTurn.findFirst({ where: { id: input.sourceTurnId, teacherId: input.teacherId, conversationId: input.conversationId }, select: { seq: true } });
      const question = current?.seq == null ? null : await tx.conversationTurn.findFirst({ where: { teacherId: input.teacherId, conversationId: input.conversationId,
        role: 'assistant', seq: { lt: current.seq }, redactedAtTs: null, invalidatedAtTs: null }, orderBy: { seq: 'desc' } });
      const before = question?.seq == null ? null : await tx.conversationTurn.findFirst({ where: { teacherId: input.teacherId, conversationId: input.conversationId,
        role: 'user', seq: { lt: question.seq }, redactedAtTs: null, invalidatedAtTs: null }, orderBy: { seq: 'desc' } });
      if (question && before) {
        const intervening = await tx.conversationTurn.findFirst({ where: { teacherId: input.teacherId, conversationId: input.conversationId,
          role: 'user', seq: { gt: question.seq!, lt: current!.seq! }, redactedAtTs: null, invalidatedAtTs: null }, select: { id: true } });
        const message = decryptFieldValue(cipher, question.content);
        const request = decryptFieldValue(cipher, before.content);
        if (!intervening && message.includes(input.args.name) && /同一个|同一人|就是这位|更新原有档案|更新原档案/u.test(message) && /新学生|新建|另建|另外一位/u.test(message)
          && request.includes(input.args.name)) original = request;
      }
    }
  }
  if (choice === 'cancel') return ok({ response: { saved: false, status: 'cancelled', summary: '已取消新增学生' } });
  if (typeof input.args.name !== 'string' || !original.includes(input.args.name)
    || !(/(?:新增|新建|添加|加|登记|录入|建档|再来)|就叫/u.test(original) || original.trim() === input.args.name && input.args.name.length >= 2)
    || /(?:不要|别|不必|不用|取消).{0,12}(?:新增|新建|添加|建档|录入)/u.test(original)) return invalid('本轮原话未授权新增该学生');
  const owned = await tx.student.findMany({ where: { teacherId: input.teacherId }, select: { id: true, name: true, grade: true, createdAtTs: true } });
  const matches = owned.filter(s => decryptFieldValue(cipher, s.name).replace(/（\d+）$/u, '') === input.args.name);
  if (matches.length && !choice) {
    const summary = '已有同名学生：是同一个人、新学生，还是取消？';
    await tx.conversationTurn.upsert({ where: { conversationId_eventKey: { conversationId: input.conversationId, eventKey: `student-name:${input.sourceTurnId}:${input.args.name}` } },
      create: { teacherId: input.teacherId, conversationId: input.conversationId, role: 'tool', eventKind: 'student_name_clarification',
        eventKey: `student-name:${input.sourceTurnId}:${input.args.name}`, content: encryptFieldValue(cipher, summary),
        toolResults: encryptJsonFieldValue(cipher, { sourceTurnId: input.sourceTurnId, name: input.args.name }) }, update: {} });
    return ok({ response: { saved: false, status: 'needs_clarification', summary, candidates: matches } });
  }
  if (matches.length && choice === 'same') {
    const selected = matches.length === 1 ? matches[0] : matches.find(s => /（\d+）$/u.test(decryptFieldValue(cipher,s.name)) && input.source.includes(decryptFieldValue(cipher,s.name)));
    if (!selected) return ok({ response: { saved: false, status: 'needs_clarification', summary: '有多个同名档案，请选择要使用的学生', candidates: matches } });
    return ok({ response: { saved: false, status: 'existing_student', summary: '已使用现有学生档案，未重复新增', studentId: selected.id } });
  }
  if (input.args.namesakeDecision && choice !== 'new') return invalid('教师尚未明确选择新学生');
  return ok({ args: { ...input.args, ...(choice === 'new' ? { namesakeDecision: 'new' } : {}) } });
}
