ALTER TABLE "LessonLedgerEntry" ADD COLUMN "occurredAtTs" TIMESTAMPTZ(3);
ALTER TABLE "LessonLedgerEntry" ADD COLUMN "amountCents" INTEGER;
ALTER TABLE "LessonLedgerEntry" ADD CONSTRAINT "LessonLedgerEntry_debt_check"
  CHECK ("entryType" <> 'debt' OR ("lessonDelta" = 0 AND "amountCents" IS NOT NULL AND "amountCents" > 0 AND "occurredAtTs" IS NOT NULL));
