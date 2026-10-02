ALTER TABLE "MediaAsset"
  ADD COLUMN "originalRetentionStatus" TEXT NOT NULL DEFAULT 'available',
  ADD COLUMN "originalDeletedAtTs" TIMESTAMPTZ(3);

CREATE INDEX "MediaAsset_originalRetentionStatus_createdAtTs_idx"
  ON "MediaAsset"("originalRetentionStatus", "createdAtTs");
