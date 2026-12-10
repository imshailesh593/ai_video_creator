CREATE TABLE "Push" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "dedupeKey" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "screen" TEXT NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "sentAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Push_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Push_dedupeKey_key" ON "Push"("dedupeKey");
CREATE INDEX "Push_sentAt_nextAttemptAt_idx" ON "Push"("sentAt", "nextAttemptAt");

ALTER TABLE "Push" ADD CONSTRAINT "Push_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
