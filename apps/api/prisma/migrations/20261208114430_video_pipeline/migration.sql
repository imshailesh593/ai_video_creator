/*
  Warnings:

  - You are about to drop the column `prompt` on the `Clip` table. All the data in the column will be lost.
  - You are about to drop the column `requestedAt` on the `Clip` table. All the data in the column will be lost.
  - Added the required column `overlayText` to the `Clip` table without a default value. This is not possible if the table is not empty.
  - Added the required column `visual` to the `Clip` table without a default value. This is not possible if the table is not empty.
  - Added the required column `voiceover` to the `Clip` table without a default value. This is not possible if the table is not empty.
  - Added the required column `userId` to the `RenderJob` table without a default value. This is not possible if the table is not empty.

*/
-- DropIndex
DROP INDEX "Clip_requestedAt_idx";

-- AlterTable
ALTER TABLE "Clip" DROP COLUMN "prompt",
DROP COLUMN "requestedAt",
ADD COLUMN     "overlayText" TEXT NOT NULL,
ADD COLUMN     "visual" TEXT NOT NULL,
ADD COLUMN     "voiceover" TEXT NOT NULL;

-- AlterTable
ALTER TABLE "RenderJob" ADD COLUMN     "attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "leaseUntil" TIMESTAMP(3),
ADD COLUMN     "userId" UUID NOT NULL;

-- AlterTable
ALTER TABLE "VideoProject" ADD COLUMN     "assetIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "GenerationRequest" (
    "id" UUID NOT NULL,
    "clipId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GenerationRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PipelineConfig" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "creditsPerSecond360" INTEGER NOT NULL DEFAULT 1,
    "creditsPerSecond720" INTEGER NOT NULL DEFAULT 3,
    "creditsPerSecond1080" INTEGER NOT NULL DEFAULT 5,
    "dailyRenderLimit" INTEGER NOT NULL DEFAULT 10,
    "dailyScriptLimit" INTEGER NOT NULL DEFAULT 20,
    "providerDailyLimit" INTEGER NOT NULL DEFAULT 40,
    "providerPerMinuteLimit" INTEGER NOT NULL DEFAULT 8,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PipelineConfig_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "GenerationRequest_createdAt_idx" ON "GenerationRequest"("createdAt");

-- CreateIndex
CREATE INDEX "RenderJob_userId_createdAt_idx" ON "RenderJob"("userId", "createdAt");

-- A double click must not start (and charge for) the same render twice.
CREATE UNIQUE INDEX "RenderJob_one_active_per_script_resolution"
  ON "RenderJob" ("scriptId", "resolution") WHERE "status" IN ('QUEUED', 'GENERATING', 'STITCHING');
ALTER TABLE "PipelineConfig" ADD CONSTRAINT "PipelineConfig_sane" CHECK (
  "id" = 1 AND "creditsPerSecond360" >= 0 AND "creditsPerSecond720" >= 0 AND "creditsPerSecond1080" >= 0);
