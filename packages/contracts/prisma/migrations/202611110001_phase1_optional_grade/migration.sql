ALTER TABLE "Student" ALTER COLUMN "grade" SET DEFAULT '';
-- No uniqueness constraint on name/grade: namesakes are resolved by the teacher.
CREATE TABLE "AiWriteReceipt" (
  "id" TEXT NOT NULL PRIMARY KEY, "teacherId" TEXT NOT NULL, "requestKey" TEXT NOT NULL,
  "summary" TEXT NOT NULL, "patch" JSONB NOT NULL,
  "createdAtTs" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "undoneAtTs" TIMESTAMPTZ(3)
);
CREATE UNIQUE INDEX "AiWriteReceipt_teacherId_requestKey_key" ON "AiWriteReceipt"("teacherId", "requestKey");
CREATE INDEX "AiWriteReceipt_teacherId_createdAtTs_idx" ON "AiWriteReceipt"("teacherId", "createdAtTs");
CREATE TABLE "AiModelCall" (
 "id" TEXT NOT NULL PRIMARY KEY, "requestId" TEXT NOT NULL, "teacherHash" TEXT NOT NULL, "round" INTEGER NOT NULL,
 "inputTokens" INTEGER, "cacheHitTokens" INTEGER, "outputTokens" INTEGER, "toolNames" JSONB NOT NULL,
 "createdAtTs" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "AiModelCall_requestId_teacherHash_idx" ON "AiModelCall"("requestId", "teacherHash");
