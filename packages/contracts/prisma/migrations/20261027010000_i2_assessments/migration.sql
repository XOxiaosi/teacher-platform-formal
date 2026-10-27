CREATE TABLE "I2AssessmentPackage" (
 "id" TEXT NOT NULL, "teacherId" TEXT NOT NULL, "identityKey" TEXT NOT NULL,
 "payloadDigest" TEXT NOT NULL, "envelopeCiphertext" TEXT NOT NULL,
 "packageCiphertext" TEXT NOT NULL, "receiveReceiptCiphertext" TEXT NOT NULL,
 "registrationReceiptCiphertext" TEXT, "examId" TEXT, "documentVersion" INTEGER,
 "state" TEXT NOT NULL DEFAULT 'pending', "controlState" TEXT NOT NULL DEFAULT 'active',
 "accessState" TEXT NOT NULL DEFAULT 'unknown',
 "receivedAtTs" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "registeredAtTs" TIMESTAMPTZ(3), "updatedAtTs" TIMESTAMPTZ(3) NOT NULL,
 CONSTRAINT "I2AssessmentPackage_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "I2AssessmentPackage_teacherId_identityKey_key" ON "I2AssessmentPackage"("teacherId","identityKey");
CREATE UNIQUE INDEX "I2AssessmentPackage_examId_key" ON "I2AssessmentPackage"("examId");
CREATE INDEX "I2AssessmentPackage_teacherId_state_idx" ON "I2AssessmentPackage"("teacherId","state");
CREATE TABLE "I2AssessmentAttempt" (
 "id" TEXT NOT NULL, "teacherId" TEXT NOT NULL, "attemptKey" TEXT NOT NULL,
 "fingerprint" TEXT NOT NULL, "packageId" TEXT, "receiptCiphertext" TEXT NOT NULL,
 "createdAtTs" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "I2AssessmentAttempt_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "I2AssessmentAttempt_teacherId_attemptKey_key" ON "I2AssessmentAttempt"("teacherId","attemptKey");
CREATE TABLE "I2AssessmentOperation" (
 "id" TEXT NOT NULL, "teacherId" TEXT NOT NULL, "requestId" TEXT NOT NULL,
 "fingerprint" TEXT NOT NULL, "packageId" TEXT NOT NULL, "resultCiphertext" TEXT NOT NULL,
 "createdAtTs" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "I2AssessmentOperation_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "I2AssessmentOperation_teacherId_requestId_key" ON "I2AssessmentOperation"("teacherId","requestId");
CREATE TABLE "I2AssessmentTransport" (
 "id" TEXT NOT NULL, "teacherId" TEXT NOT NULL, "attemptKey" TEXT NOT NULL,
 "fingerprint" TEXT NOT NULL, "createdAtTs" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "I2AssessmentTransport_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "I2AssessmentTransport_attemptKey_key" ON "I2AssessmentTransport"("attemptKey");
CREATE TABLE "I2AssessmentRevocation" (
 "id" TEXT NOT NULL, "teacherId" TEXT NOT NULL, "publicationKey" TEXT NOT NULL,
 "identityFingerprint" TEXT NOT NULL, "observedAtTs" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "I2AssessmentRevocation_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "I2AssessmentRevocation_teacherId_publicationKey_identityFingerprint_key" ON "I2AssessmentRevocation"("teacherId","publicationKey","identityFingerprint");

-- Every SQL/API/assistant/import path receives the same frozen document rule.
-- Privacy erasure first removes the I2 package, then the ordinary content rows.
CREATE FUNCTION "i2_frozen_document_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target_id TEXT;
BEGIN
 -- UPDATE of an ordinary version may move its FK into a frozen exam; checking
 -- only OLD would leave an INSERT-equivalent path around the freeze.
 IF TG_TABLE_NAME = 'TeachingContentVersion' AND TG_OP = 'UPDATE' THEN
   IF EXISTS (SELECT 1 FROM "I2AssessmentPackage" WHERE "examId" = NEW."documentId") THEN
     RAISE EXCEPTION 'I2 frozen examination cannot be rewritten or deleted' USING ERRCODE = '23514';
   END IF;
 END IF;
 IF TG_TABLE_NAME = 'TeachingContentVersion' AND TG_OP = 'INSERT' THEN target_id := NEW."documentId";
 ELSIF TG_TABLE_NAME = 'TeachingContentVersion' THEN target_id := OLD."documentId";
 ELSE target_id := OLD."id"; END IF;
 IF EXISTS (SELECT 1 FROM "I2AssessmentPackage" WHERE "examId" = target_id) THEN
   RAISE EXCEPTION 'I2 frozen examination cannot be rewritten or deleted' USING ERRCODE = '23514';
 END IF;
 IF TG_OP = 'UPDATE' OR TG_OP = 'INSERT' THEN RETURN NEW; END IF;
 RETURN OLD;
END $$;
CREATE TRIGGER "i2_frozen_document" BEFORE UPDATE OR DELETE ON "TeachingContentDocument"
 FOR EACH ROW EXECUTE FUNCTION "i2_frozen_document_guard"();
CREATE TRIGGER "i2_frozen_version" BEFORE INSERT OR UPDATE OR DELETE ON "TeachingContentVersion"
 FOR EACH ROW EXECUTE FUNCTION "i2_frozen_document_guard"();
