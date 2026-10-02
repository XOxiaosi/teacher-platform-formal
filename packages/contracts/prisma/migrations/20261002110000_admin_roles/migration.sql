ALTER TABLE "AdminAccount"
ADD COLUMN "role" TEXT,
ADD COLUMN "tokenVersion" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "AdminInvitation" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdByEmail" TEXT NOT NULL,
    "expiresAtTs" TIMESTAMPTZ(3) NOT NULL,
    "acceptedAtTs" TIMESTAMPTZ(3),
    "revokedAtTs" TIMESTAMPTZ(3),
    "createdAtTs" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAtTs" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "AdminInvitation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AdminInvitation_tokenHash_key" ON "AdminInvitation"("tokenHash");
CREATE INDEX "AdminInvitation_email_status_idx" ON "AdminInvitation"("email", "status");
CREATE INDEX "AdminInvitation_status_expiresAtTs_idx" ON "AdminInvitation"("status", "expiresAtTs");
