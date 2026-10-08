ALTER TABLE "PendingAction" ADD COLUMN "batchTaskId" TEXT,
  ADD COLUMN "batchExecutionId" TEXT,
  ADD COLUMN "batchParentId" TEXT,
  ADD COLUMN "autoSaveOnly" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "PendingAction" ADD CONSTRAINT "PendingAction_batch_binding"
  CHECK (("batchTaskId" IS NULL AND "batchExecutionId" IS NULL AND "batchParentId" IS NULL)
    OR ("batchTaskId" IS NOT NULL AND "batchExecutionId" IS NOT NULL));
ALTER TABLE "PendingAction" ADD CONSTRAINT "PendingAction_auto_save_binding"
  CHECK (NOT "autoSaveOnly" OR ("batchTaskId" IS NOT NULL AND "batchParentId" IS NULL));
CREATE INDEX "PendingAction_teacherId_batchTaskId_batchExecutionId_idx"
  ON "PendingAction"("teacherId", "batchTaskId", "batchExecutionId");
