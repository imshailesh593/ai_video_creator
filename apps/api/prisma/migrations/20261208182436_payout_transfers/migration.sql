-- AlterTable
ALTER TABLE "Payout" ADD COLUMN     "leaseUntil" TIMESTAMP(3),
ADD COLUMN     "providerStatus" TEXT,
ADD COLUMN     "sentAt" TIMESTAMP(3);

