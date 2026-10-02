ALTER TABLE "UserRequirement" ADD COLUMN "submissionKey" TEXT, ADD COLUMN "submissionFingerprint" TEXT, ADD COLUMN "attachmentExcerpt" TEXT;
CREATE UNIQUE INDEX "UserRequirement_teacherId_submissionKey_key" ON "UserRequirement"("teacherId", "submissionKey");
CREATE TABLE "UserRequirementReply" (
  "id" TEXT NOT NULL,
  "requirementId" TEXT NOT NULL,
  "teacherId" TEXT NOT NULL,
  "requestKey" TEXT NOT NULL,
  "actorEmail" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "createdAtTs" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "UserRequirementReply_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "UserRequirementReply_requirementId_requestKey_key" ON "UserRequirementReply"("requirementId", "requestKey");
CREATE INDEX "UserRequirementReply_requirementId_createdAtTs_idx" ON "UserRequirementReply"("requirementId", "createdAtTs");
ALTER TABLE "UserRequirementReply" ADD CONSTRAINT "UserRequirementReply_requirementId_fkey" FOREIGN KEY ("requirementId") REFERENCES "UserRequirement"("id") ON DELETE CASCADE ON UPDATE CASCADE;
