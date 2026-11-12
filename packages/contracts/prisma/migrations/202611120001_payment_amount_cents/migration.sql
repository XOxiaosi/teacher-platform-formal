ALTER TABLE "Payment" ADD COLUMN "amountCents" INTEGER;
UPDATE "Payment" SET "amountCents" = ROUND("amount"::numeric * 100)::integer;
ALTER TABLE "Payment" ALTER COLUMN "amountCents" SET NOT NULL;
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_amountCents_positive" CHECK ("amountCents" > 0);
