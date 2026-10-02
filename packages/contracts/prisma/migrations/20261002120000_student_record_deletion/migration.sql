ALTER TABLE "StudentRecord"
ADD COLUMN "redactedAtTs" TIMESTAMPTZ(3);

CREATE TABLE "StudentRecordDeletionReceipt" (
    "id" TEXT NOT NULL,
    "teacherId" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "expectedUpdatedAtTs" TIMESTAMPTZ(3) NOT NULL,
    "redactedAtTs" TIMESTAMPTZ(3) NOT NULL,
    "createdAtTs" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StudentRecordDeletionReceipt_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "StudentRecordDeletionReceipt_teacherId_idempotencyKey_key"
ON "StudentRecordDeletionReceipt"("teacherId", "idempotencyKey");

CREATE INDEX "StudentRecordDeletionReceipt_teacherId_studentId_recordId_idx"
ON "StudentRecordDeletionReceipt"("teacherId", "studentId", "recordId");

ALTER TABLE "StudentRecordDeletionReceipt"
ADD CONSTRAINT "StudentRecordDeletionReceipt_recordId_fkey"
FOREIGN KEY ("recordId") REFERENCES "StudentRecord"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
