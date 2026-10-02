import type { PrismaClient } from '@prisma/client';

/** Records real write ordering and optionally fails at the AI-note write. */
export function createTrackedDailyReviewClient(
  prisma: PrismaClient,
  executed: string[],
  noteError?: string,
): PrismaClient {
  return prisma.$extends({
    query: {
      lesson: {
        async update({ args, query }) {
          const result = await query(args);
          executed.push('lesson');
          return result;
        },
        async updateMany({ args, query }) {
          const result = await query(args);
          executed.push('lesson');
          return result;
        },
      },
      dailyReview: {
        async update({ args, query }) {
          const result = await query(args);
          executed.push('review');
          return result;
        },
      },
      aINote: {
        async create({ args, query }) {
          if (noteError !== undefined) {
            executed.push('ai-note');
            throw new Error(noteError);
          }
          const result = await query(args);
          executed.push('ai-note');
          return result;
        },
      },
    },
  }) as unknown as PrismaClient;
}
