-- Which video model makes a script's clips. Existing rows keep using Gemini Omni.
CREATE TYPE "VideoModel" AS ENUM ('VEO', 'OMNI');
ALTER TABLE "PipelineConfig" ADD COLUMN "videoModel" "VideoModel" NOT NULL DEFAULT 'OMNI';
ALTER TABLE "Script" ADD COLUMN "videoModel" "VideoModel" NOT NULL DEFAULT 'OMNI';
