import { PrismaClient } from '@prisma/client';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createCaptureService } from '../../../src/features/capture/index.js';
import { FIELD_ENCRYPTION_MISSING_KEY_WRITE_MESSAGE } from '../../../src/shared/field-encryption/index.js';

const prisma = new PrismaClient();
const TEACHER_ID = 'capture-safety-teacher';

beforeEach(cleanup);
afterAll(async () => {
  await cleanup();
  await prisma.$disconnect();
});

describe('capture service write safety', () => {
  it('缺少字段加密密钥时零写入并保持明确安全阻断', async () => {
    const original = process.env.ENCRYPTION_KEY;
    delete process.env.ENCRYPTION_KEY;
    let withoutKey: ReturnType<typeof createCaptureService>;
    try {
      withoutKey = createCaptureService({ prisma });
    } finally {
      if (original === undefined) delete process.env.ENCRYPTION_KEY;
      else process.env.ENCRYPTION_KEY = original;
    }

    await expect(withoutKey.createText({
      teacherId: TEACHER_ID, clientRequestId: 'capture-no-key-0001', text: '不能明文写入',
    })).rejects.toThrow(FIELD_ENCRYPTION_MISSING_KEY_WRITE_MESSAGE);
    expect(await prisma.captureEvent.count({ where: { teacherId: TEACHER_ID } })).toBe(0);
  });
});

async function cleanup() {
  const teacherId = { in: [TEACHER_ID] };
  await prisma.captureDeletionReceipt.deleteMany({ where: { teacherId } });
  await prisma.captureCandidate.deleteMany({ where: { teacherId } });
  await prisma.captureTask.deleteMany({ where: { teacherId } });
  await prisma.captureEvent.deleteMany({ where: { teacherId } });
}
