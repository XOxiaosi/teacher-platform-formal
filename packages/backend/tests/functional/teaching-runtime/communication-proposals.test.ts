import { describe, expect, it, vi } from 'vitest';
import { err, notFound, ok } from '@teacher-platform/contracts';
import type { CommunicationService } from '../../../src/features/student-communications/types.js';
import { createToolRegistry } from '../../../src/shared/tool-registry/tool-registry.js';
import {
  COMMUNICATION_PROPOSAL_TOOL_NAMES,
  registerCommunicationProposalTools,
} from '../../../src/app/teaching-runtime/communication-proposals.js';

const communication = {
  studentId: 'student-1',
  occurredAt: '2026-10-02T10:30:00+08:00',
  summary: '家长来电说明作业订正情况',
  direction: 'two_way',
  channel: 'phone',
  parentType: 'normal',
  parentConcerns: ['作业订正'],
  teacherResponses: ['下节课复查'],
  agreements: ['本周保留错题'],
  followUps: ['复查订正'],
  nextContactAtTs: '2026-10-04T12:00:00+08:00',
  relatedRecordId: 'record-1',
  sourceText: '老师原话：刚和家长电话沟通过作业订正。',
};

function createHarness(overrides: {
  listRecords?: ReturnType<typeof vi.fn>;
  prepareCreate?: ReturnType<typeof vi.fn>;
} = {}) {
  const listRecords = overrides.listRecords ?? vi.fn(async () => ok({ items: [], total: 0 }));
  const prepareCreate = overrides.prepareCreate ?? vi.fn(async () => ok({ status: 'pending_confirmation' }));
  const registry = createToolRegistry();
  registerCommunicationProposalTools(registry, {
    communications: { listRecords } as unknown as Pick<CommunicationService, 'listRecords'>,
    prepareCreate,
  });
  return { registry, listRecords, prepareCreate };
}

describe('communication proposal tools', () => {
  it('registers a scoped history query and a confirmation-only create tool', () => {
    const { registry } = createHarness();
    expect(registry.list().map(tool => tool.name)).toEqual([...COMMUNICATION_PROPOSAL_TOOL_NAMES]);
    expect(registry.list().find(tool => tool.name === 'communications.list')?.sideEffect).toBe('read');
    const create = registry.list().find(tool => tool.name === 'communications.create.prepare');
    expect(create?.sideEffect).toBe('create');
    expect(create?.description).toContain('不会联系或发送消息');
  });

  it('uses authenticated teacher identity for communication history reads', async () => {
    const listRecords = vi.fn(async () => ok({ items: [{
      record: {
        id: 'communication-1', teacherId: 'teacher-authenticated', studentId: 'student-1', sourceRecordId: 'source-1',
        category: 'parent_communication', occurredAt: new Date('2026-10-02T02:30:00Z'), summary: '家长来电说明作业订正情况',
        structuredData: { relatedRecordId: 'record-1' }, confidence: 'medium', reviewStatus: 'candidate',
        visibility: 'needs_review', importance: 'normal', supersedesId: null,
        createdAt: new Date('2026-10-02T02:31:00Z'), updatedAt: new Date('2026-10-02T02:31:00Z'),
      },
      detail: {
        id: 'detail-1', teacherId: 'teacher-authenticated', studentRecordId: 'communication-1', direction: 'two_way',
        channel: 'phone', parentType: 'normal', parentConcerns: ['作业订正'], teacherResponses: ['下节课复查'],
        agreements: ['本周保留错题'], followUps: ['复查订正'], nextContactAtTs: null,
        moderationFlagged: false, moderationReasons: [], createdAtTs: new Date('2026-10-02T02:31:00Z'),
        updatedAtTs: new Date('2026-10-02T02:31:00Z'),
      },
    }], total: 1 }));
    const { registry } = createHarness({ listRecords });
    const result = await registry.execute('communications.list', { studentId: 'student-1', page: 2 }, { teacherId: 'teacher-authenticated' });
    expect(result).toEqual(ok({ items: [{
      record: {
        id: 'communication-1', studentId: 'student-1', occurredAt: new Date('2026-10-02T02:30:00Z'),
        summary: '家长来电说明作业订正情况', reviewStatus: 'candidate', visibility: 'needs_review',
        importance: 'normal', supersedesId: null,
      },
      detail: {
        direction: 'two_way', channel: 'phone', parentType: 'normal', parentConcerns: ['作业订正'],
        teacherResponses: ['下节课复查'], agreements: ['本周保留错题'], followUps: ['复查订正'], nextContactAtTs: null,
      },
    }], total: 1 }));
    expect(listRecords).toHaveBeenCalledWith({ teacherId: 'teacher-authenticated', studentId: 'student-1', page: 2 });
  });

  it('returns ownership failures from the communication service unchanged', async () => {
    const listRecords = vi.fn(async () => err(notFound('学生不存在')));
    const { registry } = createHarness({ listRecords });
    const result = await registry.execute('communications.list', { studentId: 'foreign-student' }, { teacherId: 'teacher-1' });
    expect(result).toEqual(err(notFound('学生不存在')));
  });

  it('prepares an already-happened communication with raw source and conservative record defaults', async () => {
    const prepareCreate = vi.fn(async () => ok({ status: 'pending_confirmation' }));
    const { registry, listRecords } = createHarness({ prepareCreate });
    const result = await registry.execute('communications.create.prepare', communication, { teacherId: 'teacher-authenticated' });
    expect(result).toEqual(ok({ status: 'pending_confirmation' }));
    expect(listRecords).not.toHaveBeenCalled();
    expect(prepareCreate).toHaveBeenCalledWith({
      studentId: 'student-1',
      occurredAt: new Date('2026-10-02T02:30:00.000Z'),
      summary: '家长来电说明作业订正情况',
      direction: 'two_way',
      channel: 'phone',
      parentType: 'normal',
      parentConcerns: ['作业订正'],
      teacherResponses: ['下节课复查'],
      agreements: ['本周保留错题'],
      followUps: ['复查订正'],
      nextContactAtTs: new Date('2026-10-04T04:00:00.000Z'),
      relatedRecordId: 'record-1',
      sourceText: '老师原话：刚和家长电话沟通过作业订正。',
      reviewStatus: 'candidate',
      visibility: 'needs_review',
      teacherId: 'teacher-authenticated',
    });
  });

  it.each([
    ['teacher id injection', { ...communication, teacherId: 'someone-else' }],
    ['unknown channel', { ...communication, channel: 'email' }],
    ['missing raw source', { ...communication, sourceText: '   ' }],
    ['impossible calendar date', { ...communication, occurredAt: '2026-02-30T10:00:00+08:00' }],
    ['impossible clock time', { ...communication, occurredAt: '2026-10-02T24:30:00+08:00' }],
    ['invalid next contact time', { ...communication, nextContactAtTs: '2026-10-04T12:00:00' }],
    ['too many detail values', { ...communication, agreements: Array.from({ length: 21 }, () => 'agreement') }],
    ['pending parameter content too long', { ...communication, parentConcerns: Array.from({ length: 20 }, () => '诉'.repeat(1_000)) }],
  ])('rejects %s before creating a confirmation', async (_label, input) => {
    const { registry, prepareCreate } = createHarness();
    const result = await registry.execute('communications.create.prepare', input, { teacherId: 'teacher-1' });
    expect(result.ok).toBe(false);
    expect(prepareCreate).not.toHaveBeenCalled();
  });

  it('does not forward identity fields accepted by a caller', async () => {
    const { registry, prepareCreate } = createHarness();
    const result = await registry.execute('communications.list', { studentId: 'student-1', teacherId: 'other' }, { teacherId: 'teacher-1' });
    expect(result.ok).toBe(false);
    expect(prepareCreate).not.toHaveBeenCalled();
  });

  it('turns preparation failures into a visible result', async () => {
    const { registry } = createHarness({ prepareCreate: vi.fn(async () => { throw new Error('internal data'); }) });
    const result = await registry.execute('communications.create.prepare', communication, { teacherId: 'teacher-1' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toContain('确认卡暂时无法创建');
  });
});
