CREATE TABLE "AiBudgetSettings" (
  "id" TEXT PRIMARY KEY,
  "model" TEXT NOT NULL,
  "teacherDailyTokens" DOUBLE PRECISION NOT NULL,
  "platformDailyTokens" DOUBLE PRECISION NOT NULL,
  "teacherDailyCostMicroCny" DOUBLE PRECISION NOT NULL,
  "platformDailyCostMicroCny" DOUBLE PRECISION NOT NULL,
  "maxInputTokens" INTEGER NOT NULL,
  "maxOutputTokens" INTEGER NOT NULL,
  "inputMicroCnyPerMillion" DOUBLE PRECISION NOT NULL,
  "outputMicroCnyPerMillion" DOUBLE PRECISION NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "updatedAtTs" TIMESTAMPTZ(3) NOT NULL
);
CREATE TABLE "AiBudgetReservation" (
  "id" TEXT PRIMARY KEY,
  "teacherId" TEXT NOT NULL,
  "dayKey" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "settingsVersion" INTEGER NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'reserved',
  "maxInputTokens" INTEGER NOT NULL,
  "maxOutputTokens" INTEGER NOT NULL,
  "inputMicroCnyPerMillion" DOUBLE PRECISION NOT NULL,
  "outputMicroCnyPerMillion" DOUBLE PRECISION NOT NULL,
  "reservedTokens" DOUBLE PRECISION NOT NULL,
  "reservedCostMicroCny" DOUBLE PRECISION NOT NULL,
  "heldTokens" DOUBLE PRECISION NOT NULL,
  "heldCostMicroCny" DOUBLE PRECISION NOT NULL,
  "promptTokens" DOUBLE PRECISION,
  "completionTokens" DOUBLE PRECISION,
  "createdAtTs" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "settledAtTs" TIMESTAMPTZ(3)
);
CREATE INDEX "AiBudgetReservation_dayKey_teacherId_idx" ON "AiBudgetReservation"("dayKey", "teacherId");
CREATE INDEX "AiBudgetReservation_teacherId_createdAtTs_idx" ON "AiBudgetReservation"("teacherId", "createdAtTs");
