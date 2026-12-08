-- CreateEnum
CREATE TYPE "RefundStatus" AS ENUM ('PENDING', 'SUCCESS', 'FAILED');

-- CreateEnum
CREATE TYPE "InvoiceKind" AS ENUM ('INVOICE', 'CREDIT_NOTE');

-- DropIndex
DROP INDEX "Invoice_paymentId_key";

-- DropIndex
DROP INDEX "Plan_cashfreePlanId_key";

-- AlterTable
ALTER TABLE "Invoice" DROP COLUMN "pdfKey",
ADD COLUMN     "data" JSONB NOT NULL,
ADD COLUMN     "kind" "InvoiceKind" NOT NULL DEFAULT 'INVOICE',
ADD COLUMN     "refundId" UUID;

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "paymentRef" TEXT;

-- AlterTable
ALTER TABLE "Plan" DROP COLUMN "cashfreePlanId";

-- AlterTable
ALTER TABLE "Refund" ADD COLUMN     "status" "RefundStatus" NOT NULL DEFAULT 'SUCCESS';

-- AlterTable
ALTER TABLE "Subscription" ADD COLUMN     "checkoutSessionId" TEXT,
ADD COLUMN     "gstRateBps" INTEGER NOT NULL,
ADD COLUMN     "monthlyCredits" INTEGER NOT NULL,
ADD COLUMN     "pricePaise" INTEGER NOT NULL;

-- CreateTable
CREATE TABLE "InvoiceCounter" (
    "series" TEXT NOT NULL,
    "last" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "InvoiceCounter_pkey" PRIMARY KEY ("series")
);

-- CreateTable
CREATE TABLE "InvoiceSettings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "legalName" TEXT NOT NULL DEFAULT '',
    "address" TEXT NOT NULL DEFAULT '',
    "gstin" TEXT NOT NULL DEFAULT '',
    "stateCode" TEXT NOT NULL DEFAULT '27',
    "sac" TEXT NOT NULL DEFAULT '998314',
    "prefix" TEXT NOT NULL DEFAULT 'AV',

    CONSTRAINT "InvoiceSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BillingProfile" (
    "userId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "stateCode" TEXT NOT NULL,
    "gstin" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "BillingProfile_pkey" PRIMARY KEY ("userId")
);

-- CreateIndex
CREATE UNIQUE INDEX "Invoice_refundId_key" ON "Invoice"("refundId");

-- CreateIndex
CREATE INDEX "Invoice_paymentId_idx" ON "Invoice"("paymentId");

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "Refund"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BillingProfile" ADD CONSTRAINT "BillingProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


CREATE UNIQUE INDEX "Invoice_one_per_payment" ON "Invoice" ("paymentId") WHERE "kind" = 'INVOICE';
ALTER TABLE "Plan" ADD CONSTRAINT "Plan_sane" CHECK (
  "pricePaise" >= 100 AND "gstRateBps" BETWEEN 0 AND 10000 AND "monthlyCredits" >= 0 AND "dailyVideoLimit" >= 1);
ALTER TABLE "InvoiceSettings" ADD CONSTRAINT "InvoiceSettings_single" CHECK ("id" = 1);
