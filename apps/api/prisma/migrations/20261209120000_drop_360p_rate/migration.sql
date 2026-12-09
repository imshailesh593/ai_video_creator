-- The 360p preview is gone, so its credit rate is too.
ALTER TABLE "PipelineConfig" DROP COLUMN "creditsPerSecond360";
