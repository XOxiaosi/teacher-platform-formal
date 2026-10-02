ALTER TABLE "MediaAsset" ALTER COLUMN "sizeBytes" TYPE DOUBLE PRECISION;
ALTER TABLE "MediaAsset" ADD COLUMN "clientRequestId" TEXT;
ALTER TABLE "MediaAsset" ADD COLUMN "chunkPaths" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
CREATE UNIQUE INDEX "MediaAsset_teacherId_clientRequestId_key" ON "MediaAsset"("teacherId", "clientRequestId");
ALTER TABLE "CaptureEvent" ADD COLUMN "mediaAssetIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "ConversationTurn" ADD COLUMN "mediaAssetIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
