import { notFound } from '@teacher-platform/contracts';
import { ownStudent } from './access.js';
import { fail, requireValue, type ContentRuntime } from './runtime.js';
import type { ContentDocument, ContentPayload, ExamQuestion } from './types.js';
import { entries } from './validation.js';

// RFC4180 quoting, including embedded commas/newlines and doubled quotes.
export function parseAssessmentCsv(csv: string): string[][] {
  requireValue(typeof csv === 'string' && csv.length > 0 && csv.length <= 500000, 'CSV不能为空且最多50万字');
  const rows: string[][] = []; let row: string[] = []; let field = ''; let quoted = false;
  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i];
    if (ch === '"') {
      if (quoted && csv[i + 1] === '"') { field += '"'; i++; }
      else if (!field || quoted) quoted = !quoted;
      else requireValue(false, 'CSV引号位置不正确');
    } else if (ch === ',' && !quoted) { row.push(field); field = ''; }
    else if ((ch === '\n' || ch === '\r') && !quoted) {
      if (ch === '\r' && csv[i + 1] === '\n') i++;
      row.push(field); if (row.some(v => v.trim())) rows.push(row); row = []; field = '';
    } else field += ch;
  }
  requireValue(!quoted, 'CSV引号未闭合');
  row.push(field); if (row.some(v => v.trim())) rows.push(row);
  return rows;
}
export function csvEntries(csv: string) {
  const rows = parseAssessmentCsv(csv.replace(/^\uFEFF/, ''));
  const aliases: Record<string, string> = { questionid: 'questionId', '题号': 'questionId', '题目编号': 'questionId', score: 'score', '得分': 'score', '分数': 'score', wrongreason: 'wrongReason', '错因': 'wrongReason' };
  const first = rows[0]?.map(v => v.trim());
  requireValue(first && [2, 3].includes(first.length), 'CSV每行需要题号、得分和可选错因');
  const hasHeader = first.some(cell => aliases[cell.toLocaleLowerCase()] !== undefined);
  const headers = hasHeader ? rows.shift()!.map(v => aliases[v.trim().toLocaleLowerCase()] ?? v.trim())
    : first.length === 3 ? ['questionId', 'score', 'wrongReason'] : ['questionId', 'score'];
  requireValue(headers && headers.includes('questionId') && headers.includes('score'), 'CSV表头需要 questionId,score,wrongReason（错因可选）');
  const question = headers.indexOf('questionId'); const score = headers.indexOf('score'); const reason = headers.indexOf('wrongReason');
  requireValue(rows.length > 0 && rows.length <= 500 && new Set(headers).size === headers.length, 'CSV没有题目或表头重复');
  return rows.map(row => {
    requireValue(row.length === headers.length && row[score].trim() !== '', 'CSV列数或得分不正确');
    return { questionId: row[question].trim(), score: Number(row[score]), ...(reason >= 0 && row[reason].trim() ? { wrongReason: row[reason].trim() } : {}) };
  });
}
export interface Metric { label: string; score: number; fullScore: number; loss: number; rate: number }
function appendMetric(map: Map<string, Metric>, label: string, score: number, fullScore: number) {
  const previous = map.get(label) ?? { label, score: 0, fullScore: 0, loss: 0, rate: 0 };
  previous.score += score; previous.fullScore += fullScore; previous.loss = previous.fullScore - previous.score;
  previous.rate = previous.fullScore ? previous.score / previous.fullScore : 0; map.set(label, previous);
}
export function createAssessmentOperations(runtime: ContentRuntime) {
  async function analytics(input: { teacherId: string; studentId: string }) {
    return runtime.read(async tx => {
      requireValue(typeof input.studentId === 'string' && input.studentId.length > 0, '请指定学生后查询学情');
      await ownStudent(tx, input.teacherId, input.studentId);
      const answerRows = await tx.teachingContentDocument.findMany({ where: { teacherId: input.teacherId, studentId: input.studentId, kind: 'answers', deletedAtTs: null }, orderBy: [{ createdAtTs: 'asc' }, { id: 'asc' }] });
      const knowledge = new Map<string, Metric>(); const types = new Map<string, Metric>();
      const reasons = new Map<string, { label: string; count: number; loss: number }>();
      const history: Array<{ id: string; examId: string; examVersion: number; title: string; score: number; fullScore: number; rate: number; occurredAt: string; answerVersion: number }> = [];
      const latestByExam = new Map<string, typeof answerRows[number]>();
      for (const row of answerRows) latestByExam.set(String(runtime.dto(row).payload.examId), row);
      for (const row of latestByExam.values()) {
        const answer = runtime.dto(row); const payload = answer.payload;
        const examId = String(payload.examId); const examVersion = Number(payload.examVersion);
        let exam = payload.examSnapshot as ContentDocument | undefined;
        if (!exam) {
          const version = await tx.teachingContentVersion.findUnique({ where: { documentId_version: { documentId: examId, version: examVersion } } });
          if (!version) fail(notFound('答题来源试卷版本缺失，无法计算'));
          exam = runtime.decrypt<ContentDocument>(version.snapshotCiphertext);
        }
        const questions = exam.payload.questions as ExamQuestion[]; let score = 0; let fullScore = 0;
        for (const entry of entries(payload)) {
          const question = questions.find(q => q.id === entry.questionId);
          if (!question) fail(notFound('答题来源题目缺失'));
          score += entry.score; fullScore += question.fullScore;
          appendMetric(types, question.type, entry.score, question.fullScore);
          for (const point of question.knowledgePoints) appendMetric(knowledge, point, entry.score / question.knowledgePoints.length, question.fullScore / question.knowledgePoints.length);
          if (entry.score < question.fullScore) {
            const label = entry.wrongReason || '未记录错因'; const reason = reasons.get(label) ?? { label, count: 0, loss: 0 };
            reason.count++; reason.loss += question.fullScore - entry.score; reasons.set(label, reason);
          }
        }
        history.push({ id: answer.id, examId, examVersion, title: exam.payload.title, score, fullScore,
          rate: fullScore ? score / fullScore : 0, occurredAt: typeof exam.payload.examDate === 'string' ? exam.payload.examDate : answer.createdAt, answerVersion: answer.version });
      }
      history.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
      const latest = history.at(-1); const previous = history.at(-2);
      return { studentId: input.studentId, history, knowledgePoints: [...knowledge.values()].sort((a, b) => a.rate - b.rate),
        sourceReferences: [...latestByExam.values()].map(row => ({ type: 'TeachingContentDocument' as const, id: row.id, version: row.updatedAtTs.toISOString() })),
        questionTypes: [...types.values()], wrongReasons: [...reasons.values()].sort((a, b) => b.loss - a.loss),
        comparison: latest && previous ? { latestId: latest.id, previousId: previous.id, rateChange: latest.rate - previous.rate, scoreChange: latest.score - previous.score,
          sameFullScore: latest.fullScore === previous.fullScore } : null,
        method: '逐题统计；多知识点题目按知识点数等分分值；每份试卷采用最新有效答题记录，历史版本仍可回查。' };
    });
  }
  return { analytics };
}
export type CsvImportInput = { teacherId: string; studentId: string; examId: string; examVersion: number; csv: string; requestId: string; title?: string };
export function csvPayload(input: CsvImportInput): ContentPayload {
  return { title: input.title?.trim() || '逐题答题记录', examId: input.examId, examVersion: input.examVersion, entries: csvEntries(input.csv), source: 'csv' };
}
