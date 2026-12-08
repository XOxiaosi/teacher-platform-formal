import { notFound, versionConflict } from '@teacher-platform/contracts';
import { CONTENT_KINDS, type AnswerEntry, type ContentKind, type ContentPayload, type ExamQuestion } from './types.js';
import { fail, requireValue, type ContentRuntime, type ContentTx } from './runtime.js';
import { readable } from './access.js';
import { isTeachingPresentation } from '../../shared/teaching-presentation.js';

export function object(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}
export function validatePayload(kind: ContentKind, input: unknown): asserts input is ContentPayload {
  requireValue(CONTENT_KINDS.includes(kind), '不支持的教学内容类型');
  requireValue(object(input), 'payload 必须是对象');
  requireValue(typeof input.title === 'string' && input.title.trim().length > 0 && input.title.length <= 300, '标题不能为空且最多300字');
  requireValue(JSON.stringify(input).length <= 35 * 1024 * 1024, '单次教学内容过大，请拆分上传');
  requireValue(input.tags === undefined || (Array.isArray(input.tags) && input.tags.length <= 50 && input.tags.every(t => typeof t === 'string' && t.length <= 80)), '标签格式不正确');
  if (input.examDate !== undefined) requireValue(typeof input.examDate === 'string' && !Number.isNaN(Date.parse(input.examDate)), '考试日期格式不正确');
  if (['learning_report', 'exercise', 'annotation'].includes(kind)) {
    requireValue(typeof input.markdown === 'string' && input.markdown.trim().length > 0 && input.markdown.length <= 500000, '成果需要正文且最多50万字');
  }
  if (input.presentation !== undefined) requireValue(kind === 'learning_report' && isTeachingPresentation(input.presentation),
    '课件大纲需要标题和1至16页内容，每页包含标题及1至5条简短要点');
  if (kind === 'resource' && input.extractedText !== undefined) requireValue(typeof input.extractedText === 'string' && input.extractedText.length <= 500000, '提取正文最多50万字');
  if (kind === 'exam') {
    requireValue(Array.isArray(input.questions) && input.questions.length > 0 && input.questions.length <= 500, '试卷需包含1至500道题');
    const ids = new Set<string>();
    for (const raw of input.questions) {
      requireValue(object(raw) && typeof raw.id === 'string' && raw.id.length > 0 && raw.id.length <= 80 && !ids.has(raw.id), '题目编号不能为空或重复');
      ids.add(raw.id);
      requireValue(typeof raw.fullScore === 'number' && Number.isFinite(raw.fullScore) && raw.fullScore > 0 && raw.fullScore <= 10000, '每题满分必须为正数');
      requireValue(typeof raw.type === 'string' && raw.type.length > 0 && raw.type.length <= 80, '题型不能为空');
      requireValue(Array.isArray(raw.knowledgePoints) && raw.knowledgePoints.length > 0 && raw.knowledgePoints.length <= 20 && raw.knowledgePoints.every(p => typeof p === 'string' && p.length > 0 && p.length <= 120) && new Set(raw.knowledgePoints).size === raw.knowledgePoints.length, '每题需有不重复的知识点');
    }
  }
}
export async function validateReferences(runtime: ContentRuntime, tx: ContentTx, teacherId: string, kind: ContentKind, payload: ContentPayload) {
  delete payload.sourceReferences;
  if (payload.sourceDocuments !== undefined) {
    requireValue(Array.isArray(payload.sourceDocuments) && payload.sourceDocuments.length <= 50, '来源资料必须是编号及版本列表');
    const references: Array<{ documentId: string; version: number; title: string }> = [];
    for (const source of payload.sourceDocuments) {
      requireValue(object(source) && typeof source.id === 'string' && Number.isSafeInteger(source.version) && Number(source.version) > 0, '来源资料需要有效编号与版本');
      await tx.$queryRaw`SELECT "id" FROM "TeachingContentDocument" WHERE "id"=${source.id} FOR SHARE`;
      const row = await readable(runtime, tx, teacherId, source.id);
      if (row.version !== source.version) fail(versionConflict());
      references.push({ documentId: row.id, version: row.version, title: runtime.dto(row).payload.title });
    }
    payload.sourceReferences = references;
  }
  if (payload.sourceDocumentIds !== undefined) {
    requireValue(Array.isArray(payload.sourceDocumentIds) && payload.sourceDocumentIds.length <= 50 && payload.sourceDocumentIds.every(id => typeof id === 'string'), '来源编号必须是列表');
    payload.sourceReferences ??= [];
    for (const id of payload.sourceDocumentIds) {
      await tx.$queryRaw`SELECT "id" FROM "TeachingContentDocument" WHERE "id"=${id as string} FOR SHARE`;
      const row = await readable(runtime, tx, teacherId, id as string);
      (payload.sourceReferences as unknown[]).push({ documentId: row.id, version: row.version, title: runtime.dto(row).payload.title });
    }
  }
  if (kind !== 'answers') return;
  requireValue(typeof payload.examId === 'string' && Number.isInteger(payload.examVersion), '答题记录需要试卷及版本');
  await tx.$queryRaw`SELECT "id" FROM "TeachingContentDocument" WHERE "id"=${payload.examId} AND "teacherId"=${teacherId} FOR SHARE`;
  const exam = await tx.teachingContentDocument.findFirst({ where: { id: payload.examId, teacherId, kind: 'exam', deletedAtTs: null } });
  if (!exam) fail(notFound('试卷不存在'));
  requireValue(!await tx.i2AssessmentPackage.findFirst({where:{examId:exam.id,teacherId},select:{id:true}}), '外部冻结试卷暂不支持答卷和成绩录入');
  if (exam.version !== payload.examVersion) fail(versionConflict());
  payload.examSnapshot = runtime.dto(exam);
  const questions = runtime.decrypt<ContentPayload>(exam.payloadCiphertext).questions as ExamQuestion[];
  requireValue(Array.isArray(payload.entries) && payload.entries.length === questions.length, '必须录入试卷全部题目，缺答题请填0分');
  const seen = new Set<string>();
  for (const raw of payload.entries) {
    requireValue(object(raw) && typeof raw.questionId === 'string' && !seen.has(raw.questionId), '答题题号不能为空或重复');
    const question = questions.find(q => q.id === raw.questionId);
    requireValue(question && typeof raw.score === 'number' && Number.isFinite(raw.score) && raw.score >= 0 && raw.score <= question.fullScore, '得分必须位于0至该题满分之间');
    requireValue(raw.wrongReason === undefined || (typeof raw.wrongReason === 'string' && raw.wrongReason.length <= 300), '错因最多300字');
    seen.add(raw.questionId);
  }
}
export function entries(payload: ContentPayload) { return payload.entries as AnswerEntry[]; }
