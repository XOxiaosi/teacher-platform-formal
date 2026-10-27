import { readPrismaSchema } from '../helpers/prisma-schema.js';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { D47_AUDIT_TIME_FIELD_MATRIX, D47_NEW_TIME_FIELD_EVIDENCE } from '../fixtures/d47-audit-time-field-matrix.js';

const SEMANTICS = new Set(['INSTANT', 'BUSINESS_DATE', 'LOCAL_WALL_TIME']);
const CURRENT_SOURCES = new Set([
  'DDL_DEFAULT_PENDING_QUERY_EVIDENCE',
  'PRISMA',
  'TRUSTED_DB',
  'INPUT',
  'APP_CLOCK',
  'MIXED',
]);
const NEW_WRITE_RISKS = new Set(['LOW', 'MEDIUM', 'HIGH', 'SEALED_HIGH']);
const MIGRATION_RISKS = new Set(['LOW', 'MEDIUM', 'HIGH']);

function stripPrismaComments(schema: string): string {
  return schema
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
}

function extractDateTimeFieldKeys(schema: string): string[] {
  const keys: string[] = [];
  let currentModel: string | undefined;

  for (const rawLine of stripPrismaComments(schema).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!currentModel) {
      const modelMatch = line.match(/^model\s+(\w+)\s*\{$/);
      if (modelMatch) currentModel = modelMatch[1];
      continue;
    }
    if (line === '}') {
      currentModel = undefined;
      continue;
    }
    const fieldMatch = line.match(/^(\w+)\s+DateTime(?:\?|\[\])?(?:\s|$)/);
    if (fieldMatch) keys.push(`${currentModel}.${fieldMatch[1]}`);
  }

  if (currentModel) throw new Error(`Prisma model未闭合: ${currentModel}`);
  return keys;
}

describe('D47 audit-time field matrix boundary', () => {
  it('schema扫描器接受缩进结束括号并忽略行注释与块注释', () => {
    const schema = `
      model Probe {
        occurredAt DateTime
        // ignoredAt DateTime
        /* ignoredBlockAt DateTime */
        optionalAt DateTime?
        }
    `;
    expect(extractDateTimeFieldKeys(schema)).toEqual(['Probe.occurredAt', 'Probe.optionalAt']);
  });

  it('手工矩阵与Prisma schema的170个DateTime字段双向完全一致', () => {
    const schemaKeys = extractDateTimeFieldKeys(readPrismaSchema());
    const matrixKeys = D47_AUDIT_TIME_FIELD_MATRIX.map((entry) => entry.key);
    const uniqueMatrixKeys = new Set(matrixKeys);

    expect(schemaKeys).toHaveLength(170);
    expect(matrixKeys).toHaveLength(170);
    expect(uniqueMatrixKeys.size).toBe(matrixKeys.length);
    expect(schemaKeys.filter((key) => !uniqueMatrixKeys.has(key))).toEqual([]);
    expect(matrixKeys.filter((key) => !schemaKeys.includes(key))).toEqual([]);
  });

  it('冻结166个instant、四个业务日期与零本地墙上时间', () => {
    const instantKeys = D47_AUDIT_TIME_FIELD_MATRIX
      .filter((entry) => entry.semantics === 'INSTANT')
      .map((entry) => entry.key);
    const businessDateKeys = D47_AUDIT_TIME_FIELD_MATRIX
      .filter((entry) => entry.semantics === 'BUSINESS_DATE')
      .map((entry) => entry.key);
    const localWallTimeKeys = D47_AUDIT_TIME_FIELD_MATRIX
      .filter((entry) => entry.semantics === 'LOCAL_WALL_TIME')
      .map((entry) => entry.key);

    expect(instantKeys).toHaveLength(166);
    expect(businessDateKeys).toEqual(['DailyReview.dateTs', 'Schedule.recurrenceDay', 'RecurrenceRule.startDate', 'RecurrenceRule.endDate']);
    expect(localWallTimeKeys).toEqual([]);
  });

  it('新增53个字段逐项登记来源、用途和真实代码路径', () => {
    const evidenceKeys = D47_NEW_TIME_FIELD_EVIDENCE.map((entry) => entry.key);
    const schemaKeys = extractDateTimeFieldKeys(readPrismaSchema());
    expect(evidenceKeys).toHaveLength(53);
    expect(new Set(evidenceKeys).size).toBe(53);
    for (const entry of D47_NEW_TIME_FIELD_EVIDENCE) {
      expect(schemaKeys).toContain(entry.key);
      expect(D47_AUDIT_TIME_FIELD_MATRIX.find(field => field.key === entry.key)?.currentSource).toBe(entry.source);
      expect(entry.purpose.length).toBeGreaterThan(4);
      expect(existsSync(resolve(process.cwd(), '../..', entry.path))).toBe(true);
    }
  });

  it('C3-1七项接收、登记与撤销审计字段逐项绑定数据库时刻及无历史转换', () => {
    const additions = ['I2AssessmentPackage.receivedAtTs','I2AssessmentPackage.registeredAtTs','I2AssessmentPackage.updatedAtTs',
      'I2AssessmentAttempt.createdAtTs','I2AssessmentOperation.createdAtTs','I2AssessmentTransport.createdAtTs','I2AssessmentRevocation.observedAtTs'];
    for (const key of additions) {
      expect(D47_AUDIT_TIME_FIELD_MATRIX.find(entry => entry.key === key)).toEqual({
        key,semantics:'INSTANT',currentSource:'TRUSTED_DB',newWriteRisk:'LOW',migrationRisk:'LOW',
      });
      expect(D47_NEW_TIME_FIELD_EVIDENCE.find(entry => entry.key === key)?.purpose).toContain('数据库');
    }
  });

  it('A22八项删除、版本与协作审计字段逐项绑定数据库时间及用途', () => {
    const additions = [
      ['ParentFeedback.deletedAtTs', '草稿删除墓碑', 'HIGH'],
      ['TeachingContentDocument.deletedAtTs', '24小时', 'LOW'],
      ['TeachingContentDocument.createdAtTs', '首次保存', 'LOW'],
      ['TeachingContentDocument.updatedAtTs', '单调版本', 'LOW'],
      ['TeachingContentVersion.createdAtTs', '不可变正文快照', 'LOW'],
      ['TeachingContentReceipt.createdAtTs', '幂等收据', 'LOW'],
      ['TeachingContentGrant.createdAtTs', '共享注册库', 'LOW'],
      ['TeachingContentGrant.updatedAtTs', '撤权', 'LOW'],
    ] as const;
    for (const [key, purpose, migrationRisk] of additions) {
      expect(D47_AUDIT_TIME_FIELD_MATRIX.find(entry => entry.key === key)).toEqual({
        key, semantics: 'INSTANT', currentSource: 'TRUSTED_DB', newWriteRisk: 'LOW', migrationRisk,
      });
      expect(D47_NEW_TIME_FIELD_EVIDENCE.find(entry => entry.key === key)?.purpose).toContain(purpose);
    }
  });

  it('课酬快照登记数据库冻结与恢复来源，历史缺价不可用当前价推断', () => {
    expect(D47_AUDIT_TIME_FIELD_MATRIX.find(entry => entry.key === 'Lesson.feeSnapshotAtTs')).toEqual({
      key: 'Lesson.feeSnapshotAtTs', semantics: 'INSTANT', currentSource: 'MIXED',
      newWriteRisk: 'MEDIUM', migrationRisk: 'HIGH',
    });
    const evidence = D47_NEW_TIME_FIELD_EVIDENCE.find(entry => entry.key === 'Lesson.feeSnapshotAtTs');
    expect(evidence?.purpose).toContain('封存缺价');
    expect(evidence?.purpose).toContain('导入保留原快照');
    expect(evidence?.purpose).toContain('不是课次发生日期');
  });

  it('每项四维分类均使用冻结枚举，Student创建时刻反映query-event实证', () => {
    for (const entry of D47_AUDIT_TIME_FIELD_MATRIX) {
      expect(SEMANTICS.has(entry.semantics)).toBe(true);
      expect(CURRENT_SOURCES.has(entry.currentSource)).toBe(true);
      expect(NEW_WRITE_RISKS.has(entry.newWriteRisk)).toBe(true);
      expect(MIGRATION_RISKS.has(entry.migrationRisk)).toBe(true);
    }

    expect(D47_AUDIT_TIME_FIELD_MATRIX.find((entry) => entry.key === 'Student.createdAtTs')).toEqual({
      key: 'Student.createdAtTs',
      semantics: 'INSTANT',
      currentSource: 'TRUSTED_DB',
      newWriteRisk: 'LOW',
      migrationRisk: 'HIGH',
    });
  });
});
