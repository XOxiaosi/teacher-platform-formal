import { createRequire } from 'node:module';

const url = new URL(process.env.DATABASE_URL ?? '');
if (url.hostname !== '127.0.0.1' || !url.port || ['5432', '55432'].includes(url.port)
  || process.env.PORT !== '17828' || process.env.LOCAL_SAFE_MODE !== 'true') {
  throw new Error('Octop 验收额度只在隔离本机环境初始化。');
}

const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');
const { createAiBudgetService } = require('../packages/backend/dist/features/provider-usage/ai-budget-service.js');
const prisma = new PrismaClient();
try {
  const budget = createAiBudgetService(prisma);
  if (!await budget.policy()) {
    await budget.configure({ model: 'deepseek-flash', teacherDailyTokens: 1_000_000,
      platformDailyTokens: 2_000_000, teacherDailyCostMicroCny: 5_000_000,
      platformDailyCostMicroCny: 8_000_000, maxInputTokens: 65_536, maxOutputTokens: 8_192,
      // DeepSeek Flash peak CNY prices, with uncached input as the conservative estimate.
      inputMicroCnyPerMillion: 2_000_000, outputMicroCnyPerMillion: 8_000_000 }, 0, 'octop-local@example.invalid');
  }
} finally {
  await prisma.$disconnect();
}
