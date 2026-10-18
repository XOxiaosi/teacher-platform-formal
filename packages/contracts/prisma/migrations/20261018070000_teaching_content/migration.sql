CREATE TABLE "TeachingContentDocument" (
  "id" TEXT NOT NULL, "teacherId" TEXT NOT NULL, "kind" TEXT NOT NULL,
  "studentId" TEXT, "parentId" TEXT, "visibility" TEXT NOT NULL DEFAULT 'private',
  "version" INTEGER NOT NULL DEFAULT 1, "payloadCiphertext" TEXT NOT NULL,
  "deletedAtTs" TIMESTAMPTZ(3), "createdAtTs" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAtTs" TIMESTAMPTZ(3) NOT NULL, CONSTRAINT "TeachingContentDocument_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "TeachingContentVersion" (
  "id" TEXT NOT NULL, "teacherId" TEXT NOT NULL, "documentId" TEXT NOT NULL, "version" INTEGER NOT NULL,
  "snapshotCiphertext" TEXT NOT NULL, "createdAtTs" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TeachingContentVersion_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "TeachingContentOriginal" (
  "id" TEXT NOT NULL, "teacherId" TEXT NOT NULL, "documentId" TEXT NOT NULL, "contentCiphertext" TEXT NOT NULL, "recognitionCiphertext" TEXT,
  CONSTRAINT "TeachingContentOriginal_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "TeachingContentReceipt" (
  "id" TEXT NOT NULL, "teacherId" TEXT NOT NULL, "requestId" TEXT NOT NULL,
  "fingerprint" TEXT NOT NULL, "resultCiphertext" TEXT NOT NULL,
  "createdAtTs" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TeachingContentReceipt_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "TeachingContentGrant" (
  "id" TEXT NOT NULL, "ownerTeacherId" TEXT NOT NULL, "collaboratorTeacherId" TEXT NOT NULL,
  "permissionsCiphertext" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT 'active',
  "createdAtTs" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAtTs" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "TeachingContentGrant_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "TeachingContentDocument_teacherId_kind_deletedAtTs_idx" ON "TeachingContentDocument"("teacherId", "kind", "deletedAtTs");
CREATE INDEX "TeachingContentDocument_teacherId_studentId_kind_idx" ON "TeachingContentDocument"("teacherId", "studentId", "kind");
CREATE INDEX "TeachingContentDocument_parentId_idx" ON "TeachingContentDocument"("parentId");
CREATE UNIQUE INDEX "TeachingContentVersion_documentId_version_key" ON "TeachingContentVersion"("documentId", "version");
CREATE UNIQUE INDEX "TeachingContentOriginal_documentId_key" ON "TeachingContentOriginal"("documentId");
CREATE UNIQUE INDEX "TeachingContentReceipt_teacherId_requestId_key" ON "TeachingContentReceipt"("teacherId", "requestId");
CREATE UNIQUE INDEX "TeachingContentGrant_ownerTeacherId_collaboratorTeacherId_key" ON "TeachingContentGrant"("ownerTeacherId", "collaboratorTeacherId");
CREATE INDEX "TeachingContentGrant_collaboratorTeacherId_status_idx" ON "TeachingContentGrant"("collaboratorTeacherId", "status");
ALTER TABLE "TeachingContentVersion" ADD CONSTRAINT "TeachingContentVersion_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "TeachingContentDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TeachingContentOriginal" ADD CONSTRAINT "TeachingContentOriginal_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "TeachingContentDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE;
