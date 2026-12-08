import { FEEDBACK_METHODOLOGY, LESSON_FEEDBACK_STYLE, PERIOD_FEEDBACK_STYLE } from '../../../features/feedback/feedback-methodology.js';
import { err, internalError, notFound, ok, validationError, type CommonError, type Result } from '@teacher-platform/contracts';
import { createFieldCipherFromEnv, decryptFieldValue } from '../../../shared/field-encryption/index.js';
import { resolveFeedbackEvidence } from '../../../features/feedback/feedback-evidence-resolver.js';
import { dshTeachingSessionId } from '../../teaching-runtime/dsh-runtime-driver.js';
import type { FeedbackEvidenceItem } from '../assemble-parent-feedback-context/types.js';
import type {
  CreateGenerateFeedbackDraftUseCaseOptions,
  GenerateFeedbackDraftUseCase,
  GenerateFeedbackDraftInput,
  FeedbackClassSize,
  FeedbackParentType,
  FeedbackFocus,
} from './types.js';

type DraftMessage = { role: 'system' | 'user'; content: string };

interface StudentRecord {
  id: string;
  name: string;
  grade: string;
  stageGoal: string | null;
}

interface LessonRecord {
  id: string;
  dateTs: Date;
  progress: string | null;
  studentState: string | null;
  homework: string | null;
  teacherNote: string | null;
}

interface HistoryFeedbackItem {
  title: string;
  content: string;
}

export function createGenerateFeedbackDraftUseCase(
  options: CreateGenerateFeedbackDraftUseCaseOptions,
): GenerateFeedbackDraftUseCase {
  const getClient = options.getClient ?? (async () => options.prisma);
  const { runtimeDriver, context } = options;
  const cipher = options.cipher ?? createFieldCipherFromEnv();

  return {
    async execute(input: GenerateFeedbackDraftInput) {
      const prisma = await getClient();
      const student = await prisma.student.findUnique({ where: { id: input.studentId } });
      if (!student || student.teacherId !== input.teacherId) {
        return err(notFound('学生不存在'));
      }

      const assembled = await context.execute({
        teacherId: input.teacherId,
        studentId: input.studentId,
        lessonIds: input.lessonIds,
        recordIds: input.recordIds,
        ...(input.period !== undefined ? { period: input.period } : {}),
        ...(input.teacherObservation !== undefined ? { teacherObservation: input.teacherObservation } : {}),
      });
      if (!assembled.ok) return assembled;

      const finalEvidence = assembled.value.evidence;
      const finalLessonIds = assembled.value.lessonIds ?? [];
      if (!finalEvidence.length && !input.teacherObservation?.trim()) return err(validationError('请勾选实际观察或补充一个课堂细节', 'evidence'));
      const admitted = await resolveFeedbackEvidence({ client: prisma, teacherId: input.teacherId, studentId: input.studentId,
        references: finalEvidence, cipher });
      if (!admitted.ok) return admitted;

      const historyFeedback = await prisma.parentFeedback.findMany({ where: { teacherId: input.teacherId, studentId: input.studentId, deletedAtTs: null, status: { not: 'archived' } },
        orderBy: { createdAtTs: 'desc' }, take: 3, select: { title: true, content: true } });
      const messages = buildMessages({
        student: { ...student, name: decryptFieldValue(cipher, student.name), grade: decryptFieldValue(cipher, student.grade),
          stageGoal: null },
        lessons: [],
        evidence: admitted.value,
        tone: input.tone ?? 'warm',
        classSize: input.classSize,
        parentType: input.parentType,
        focus: input.focus,
        observationNotes: input.observationNotes,
        teacherObservation: input.teacherObservation,
        ...(input.period ? { period: { from: assembled.value.windowStart, to: assembled.value.windowEnd } } : {}),
        historyFeedback: historyFeedback.map(item => ({ title: decryptFieldValue(cipher, item.title).slice(0, 200), content: decryptFieldValue(cipher, item.content).slice(0, 1500) })),
      });

      const response = await runDraftModel({ messages, input, runtimeDriver });
      if (!response.ok) return response;

      const current = await resolveFeedbackEvidence({ client: prisma, teacherId: input.teacherId, studentId: input.studentId,
        references: admitted.value, cipher });
      if (!current.ok) return current;
      const name = decryptFieldValue(cipher, student.name);
      const parsed = parseDraft(response.value, name);
      const content = input.teacherObservation === undefined ? parsed.content
        : omitUnobservedLessonItems(parsed.content, input.teacherObservation, current.value);
      if (!content.trim()) return err(validationError('AI 尚未返回完整反馈内容', 'content'));

      return ok({
        studentId: student.id,
        lessonIds: finalLessonIds,
        title: input.period ? `${name}阶段反馈` : input.teacherObservation !== undefined ? `${name}课后反馈` : parsed.title,
        content,
        rationale: parsed.rationale,
        source: 'ai' as const,
        evidence: current.value,
        windowStart: assembled.value.windowStart,
        windowEnd: assembled.value.windowEnd,
        classSize: input.classSize,
        parentType: input.parentType,
        focus: input.focus,
      });
    },
  };
}

async function runDraftModel(input: {
  messages: Array<{ role: 'system' | 'user'; content: string }>;
  input: GenerateFeedbackDraftInput;
  runtimeDriver: CreateGenerateFeedbackDraftUseCaseOptions['runtimeDriver'];
}): Promise<Result<string, CommonError>> {
  if (!input.input.runtime) return err(validationError('反馈草稿缺少 DSH 执行身份', 'runtime'));
  const response = await input.runtimeDriver.run({
    teacherId: input.input.teacherId,
    taskId: input.input.runtime.taskId,
    executionId: input.input.runtime.executionId,
    writingMode: 'feedback_draft',
    message: input.messages.map(message => `${message.role === 'system' ? '系统规范' : '本次材料'}：\n${message.content}`).join('\n\n'),
    sessionRef: input.input.runtime.resume ? dshTeachingSessionId({
      teacherId: input.input.teacherId,
      taskId: input.input.runtime.taskId,
      contextEpoch: input.input.runtime.contextEpoch,
    }) : null,
    contextEpoch: input.input.runtime.contextEpoch,
    checkpoint: null,
    history: [],
    tools: {
      definitions: [],
      async execute() { return err(validationError('反馈草稿生成不开放工具调用', 'tool')); },
    },
    signal: new AbortController().signal,
  });
  if (!response.ok) {
    return err(response.error.retryable
      ? internalError(response.error.message)
      : validationError(response.error.message, response.error.field));
  }
  if (response.value.status !== 'succeeded') {
    return err(validationError('现有材料不足以生成反馈，请补充记录后重试', 'evidence'));
  }
  if (hasProviderControlMarkup(response.value.reply)) {
    return err(validationError('本次未生成可保存的反馈正文，请新建反馈后再试。', 'content'));
  }
  return ok(response.value.reply);
}

function hasProviderControlMarkup(reply: string) {
  return /\|\|\s*DSML\s*\|\||<\/?\s*(?:tool[_-]calls?|function[_-]calls?|think|reasoning)\b|<\|\s*(?:tool|function)[a-z_-]*\s*\|>/iu.test(reply.normalize('NFKC'));
}

function formatEvidenceItem(item: FeedbackEvidenceItem): string {
  const typeLabel = item.type === 'assessment' ? '成绩' : item.type === 'record' ? '档案' : '课程';
  const parts: string[] = [];
  parts.push(`[${typeLabel}] ${item.occurredAt}`);
  if (item.category) parts.push(`类别：${item.category}`);
  if (item.summary) parts.push(`摘要：${item.summary}`);
  if (item.examName) parts.push(`考试：${item.examName}`);
  if (item.subject) parts.push(`科目：${item.subject}`);
  if (item.score !== null) {
    const scoreParts: string[] = [`分数：${item.score}`];
    if (item.fullScore !== null) scoreParts.push(`满分：${item.fullScore}`);
    if (item.previousScore !== null) scoreParts.push(`上次：${item.previousScore}`);
    parts.push(scoreParts.join(' / '));
  }
  if (item.parentConcerns?.length) {
    parts.push(`关注点：${item.parentConcerns.join('、')}`);
  }
  if (item.followUps?.length) {
    parts.push(`待办：${item.followUps.join('、')}`);
  }
  return parts.join(' | ');
}

const SYSTEM_PROMPT = FEEDBACK_METHODOLOGY;

function classSizeLabel(cs?: FeedbackClassSize): string {
  if (!cs) return '未指定，按默认推';
  switch (cs) {
    case '1v1': return '1对1';
    case 'small': return '小班';
    case 'large': return '大班';
    default: return '未指定，按默认推';
  }
}

function parentTypeLabel(pt?: FeedbackParentType): string {
  if (!pt) return '未指定，按默认推';
  switch (pt) {
    case 'normal': return '普通';
    case 'scores': return '只认分';
    case 'sensitive': return '玻璃心';
    default: return '未指定，按默认推';
  }
}

function focusLabel(f?: FeedbackFocus): string {
  if (!f) return '未指定，按默认推';
  switch (f) {
    case 'highlight': return '高光/进步';
    case 'problem': return '发现问题';
    case 'cooperation': return '需家长配合';
    case 'summary': return '阶段小结';
    default: return '未指定，按默认推';
  }
}

function buildMessages(input: {
  student: StudentRecord;
  lessons: LessonRecord[];
  evidence: FeedbackEvidenceItem[];
  tone: string;
  classSize?: FeedbackClassSize;
  parentType?: FeedbackParentType;
  focus?: FeedbackFocus;
  historyFeedback: HistoryFeedbackItem[];
  observationNotes?: string;
  teacherObservation?: string;
  period?: { from: string; to: string };
}): DraftMessage[] {
  const lessonText = input.lessons
    .map((lesson, index) => [
      `第 ${index + 1} 节课`,
      `日期：${lesson.dateTs.toISOString()}`,
      `进度：${lesson.progress ?? '未记录'}`,
      `状态：${lesson.studentState ?? '未记录'}`,
      `作业：${lesson.homework ?? '未记录'}`,
      `备注：${lesson.teacherNote ?? '未记录'}`,
    ].join('\n'))
    .join('\n\n');

  const evidenceText = input.evidence.length > 0
    ? input.evidence.map(formatEvidenceItem).join('\n')
    : '（暂无可信记录）';

  const historyText = input.historyFeedback.length > 0
    ? input.historyFeedback.map((h, i) => `第 ${i + 1} 条\n标题：${h.title}\n内容：${h.content}`).join('\n\n')
    : '无';
  const beijingDate = (instant: string) => new Date(instant).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' });

  return [
    {
      role: 'system',
      content: input.period ? PERIOD_FEEDBACK_STYLE : input.teacherObservation !== undefined ? LESSON_FEEDBACK_STYLE : SYSTEM_PROMPT,
    },
    {
      role: 'user',
      content: [
        `学生：${input.student.name}`,
        `年级：${input.student.grade}`,
        `阶段目标：${input.student.stageGoal ?? '未记录'}`,
        `语气：${input.tone}`,
        `班型：${classSizeLabel(input.classSize)}`,
        `家长类型：${parentTypeLabel(input.parentType)}`,
        `反馈目标：${focusLabel(input.focus)}`,
        `教师选择的观察方向（仅作写作重点，不替代正式事实）：${input.observationNotes || '未指定'}`,
        ...(input.teacherObservation?.trim() ? [`本次教师提交的课堂观察：${JSON.stringify(input.teacherObservation)}`] : []),
        ...(input.period ? [`反馈日期范围（北京时间）：${beijingDate(input.period.from)} 至 ${beijingDate(input.period.to)}`] : []),
        '课程记录：',
        lessonText || '（未指定具体课程）',
        '',
        '学生可信记录（成绩/档案）：',
        evidenceText,
        '',
        '该生近期历史反馈（仅沟通背景和避免雷同，不是本次课堂事实）：',
        historyText,
      ].join('\n'),
    },
  ];
}

const LESSON_EVIDENCE_TOPICS = [
  /小测|小考|(?:随堂|课堂|当堂|课上)(?:测试|测验|检测)/u,
  /(?:上(?:一?[次节堂回]|周)|此前|之前)(?:课(?:后)?)?(?:布置的|留的|的)?(?:作业|练习)/u,
];

/** Keep the teacher's own facts and validated records distinct from model filler. */
function omitUnobservedLessonItems(content: string, observation: string, evidence: FeedbackEvidenceItem[]) {
  const sources = [observation, ...evidence.flatMap(item => [item.summary, item.examName])].join('\n');
  const unsupported = LESSON_EVIDENCE_TOPICS.filter(topic => !topic.test(sources));
  if (!unsupported.some(topic => topic.test(content))) return content;
  return content.replace(/[^。！？!?\n]+[。！？!?]?/gu, sentence => {
    const ending = sentence.match(/[。！？!?]$/u)?.[0] ?? '';
    const parts = (ending ? sentence.slice(0, -1) : sentence).split(/([，,；;])/u);
    const kept: string[] = [];
    let removed = false;
    for (let index = 0; index < parts.length; index += 2) {
      const clause = parts[index].trim();
      const danglingNote = removed && /^(?:所以|因此|该部分|这部分)?\s*(?:就)?(?:先不说|先不提|不展开|不赘述|暂不说明|暂不提及|暂略过|略过不写)/u.test(clause);
      if (unsupported.some(topic => topic.test(clause)) || danglingNote) { removed = true; continue; }
      if (clause) kept.push(`${kept.length ? parts[index - 1] : ''}${clause}`);
    }
    return kept.length ? kept.join('') + ending : '';
  }).trim();
}

function parseDraft(content: string, studentName: string) {
  const titleMatch = content.match(/标题[:：]\s*(.+)/);
  // 内容：抓取从"内容："后到"所以这样写："之前（含换行）
  const contentMatch = content.match(/内容[:：][ \t]*([\s\S]*?)(?=\n\s*所以这样写[:：]|$)/);
  const rationaleMatch = content.match(/所以这样写[:：]\s*(.+)/);

  return {
    title: titleMatch?.[1]?.trim() || `${studentName}近期学习反馈`,
    content: contentMatch ? contentMatch[1].trim() : (titleMatch || rationaleMatch ? '' : content.trim()),
    rationale: rationaleMatch?.[1]?.trim() || '',
  };
}
