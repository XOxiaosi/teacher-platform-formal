ALTER TABLE "Student" ADD COLUMN "unitPriceCents" INTEGER;
ALTER TABLE "Student" ADD CONSTRAINT "Student_unitPriceCents_nonnegative" CHECK ("unitPriceCents" >= 0);
ALTER TABLE "Lesson" ADD COLUMN "lessonFeeCents" INTEGER;
ALTER TABLE "Lesson" ADD COLUMN "feeSnapshotAtTs" TIMESTAMPTZ(3);
ALTER TABLE "Lesson" ADD CONSTRAINT "Lesson_lessonFeeCents_nonnegative" CHECK ("lessonFeeCents" >= 0);

-- Existing completed attendance has no historical price evidence. Keep it unknown,
-- including after attendance corrections; never substitute today's student price.
UPDATE "Lesson" SET "feeSnapshotAtTs" = "createdAtTs" WHERE "status" IN ('attended', 'absent');

-- Every writing path (manual completion, backfill, assistant, status correction)
-- shares this boundary. A null fee is also a frozen snapshot, distinct from zero.
CREATE FUNCTION freeze_lesson_fee() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD."feeSnapshotAtTs" IS NOT NULL THEN
    NEW."lessonFeeCents" := OLD."lessonFeeCents";
    NEW."feeSnapshotAtTs" := OLD."feeSnapshotAtTs";
  ELSIF NEW."feeSnapshotAtTs" IS NULL AND NEW."status" IN ('attended', 'absent') THEN
    SELECT "unitPriceCents" INTO NEW."lessonFeeCents" FROM "Student"
      WHERE "id" = NEW."studentId" AND "teacherId" = NEW."teacherId" FOR SHARE;
    NEW."feeSnapshotAtTs" := clock_timestamp();
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER lesson_fee_snapshot BEFORE INSERT OR UPDATE ON "Lesson"
  FOR EACH ROW EXECUTE FUNCTION freeze_lesson_fee();
