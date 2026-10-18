ALTER TABLE "ParentFeedback" ADD COLUMN "deletedAtTs" TIMESTAMPTZ(3);
ALTER TABLE "FeedbackDraftTask" ADD COLUMN "resultFeedbackId" TEXT;
CREATE INDEX "ParentFeedback_teacherId_deletedAtTs_idx" ON "ParentFeedback"("teacherId", "deletedAtTs");
