ALTER TABLE "ChannelMessage"
  ADD COLUMN "processingStartedAtTs" TIMESTAMPTZ(3),
  ADD COLUMN "processingLeaseUntilTs" TIMESTAMPTZ(3);
