ALTER TABLE "Payment" ADD COLUMN "proofKey" TEXT,
ADD COLUMN "proofReference" TEXT,
ADD COLUMN "proofSubmittedAt" TIMESTAMP(3);

CREATE TABLE "OutreachContact" (
    "id" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "institution" TEXT,
    "source" TEXT NOT NULL,
    "nextCallAt" TIMESTAMP(3),
    "doNotCall" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OutreachContact_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "OutreachCall" (
    "id" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "caller" TEXT NOT NULL,
    "outcome" TEXT,
    "note" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OutreachCall_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "OutreachContact_phone_key" ON "OutreachContact"("phone");
CREATE INDEX "OutreachContact_doNotCall_nextCallAt_idx" ON "OutreachContact"("doNotCall", "nextCallAt");
CREATE INDEX "OutreachCall_contactId_startedAt_idx" ON "OutreachCall"("contactId", "startedAt");

ALTER TABLE "OutreachCall" ADD CONSTRAINT "OutreachCall_contactId_fkey"
FOREIGN KEY ("contactId") REFERENCES "OutreachContact"("id") ON DELETE CASCADE ON UPDATE CASCADE;
