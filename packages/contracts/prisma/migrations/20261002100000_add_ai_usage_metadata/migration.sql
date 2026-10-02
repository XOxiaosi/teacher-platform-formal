ALTER TABLE "AiBudgetReservation"
  ADD COLUMN "taskId" TEXT,
  ADD COLUMN "executionId" TEXT,
  ADD COLUMN "channel" TEXT,
  ADD COLUMN "functionCategory" TEXT;

CREATE INDEX "AiBudgetReservation_createdAtTs_channel_functionCategory_idx"
  ON "AiBudgetReservation"("createdAtTs", "channel", "functionCategory");
CREATE INDEX "AiBudgetReservation_taskId_executionId_idx"
  ON "AiBudgetReservation"("taskId", "executionId");
