-- Existing bindings remain intact and require a new scan before a runtime can resume.
ALTER TABLE "ChannelIdentity" ADD COLUMN "sessionCiphertext" TEXT;
