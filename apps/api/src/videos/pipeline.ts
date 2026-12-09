/**
 * The render state machine. A job is QUEUED → GENERATING (one clip per step) →
 * STITCHING → COMPLETED, or ends FAILED / BLOCKED with the credits returned.
 * Every function here is safe to run twice, because queues redeliver.
 */
import { videoFailed, videoReady } from '../email/messages.js';
import { queueEmail } from '../email/outbox.js';
import { entitlement } from '../billing/billing.js';
import { applyCreditsTx } from '../credits/credits.js';
import { withUserLock, type Db } from '../db.js';
import type { Brief, EndCard, ScriptContent, AiClient } from './ai-client.js';
import { AiError } from './ai-client.js';
import type { JobStatus, Resolution, VideoModel } from '../generated/prisma/client.js';

export class VideoError extends Error {}

/** New videos are made at 720p or 1080p. P360 stays in the enum only for videos made before the preview was dropped. */
export const RESOLUTIONS = { '720p': 'P720', '1080p': 'P1080' } as const;
export type ResolutionName = keyof typeof RESOLUTIONS;
export const resolutionName = (r: Resolution) => ({ P360: '360p', P720: '720p', P1080: '1080p' })[r];

export const ACTIVE: JobStatus[] = ['QUEUED', 'GENERATING', 'STITCHING'];
const MAX_ATTEMPTS = 3;
const LEASE_MS = 30 * 60_000;
const QUOTA_WAIT_SECONDS = 600;

/** The longest clip each video model makes in one call. */
export const MODEL_MAX_SECONDS: Record<VideoModel, number> = { VEO: 8, OMNI: 15 };
export const modelName = (model: VideoModel) => model.toLowerCase() as 'veo' | 'omni';

/** Splits a video into scenes, each short enough for one model call. */
export function sceneLengths(totalSeconds: number, maxClip = MODEL_MAX_SECONDS.OMNI): number[] {
  const count = Math.ceil(totalSeconds / maxClip);
  const each = Math.floor(totalSeconds / count);
  return Array.from({ length: count }, (_, i) => (i < totalSeconds % count ? each + 1 : each));
}

/** Speech needs about 0.8 s a word. Beyond this the voice would be cut off at the end of its scene. */
export const maxVoiceoverWords = (seconds: number) => Math.floor(seconds * 1.5);
export const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** The closing card: on unless the customer turned it off. */
export function endCardFor(brief: Brief): EndCard | null {
  if (brief.endCard === false || !brief.businessName) return null;
  return {
    title: brief.businessName,
    tagline: brief.callToAction ?? '',
    contact: brief.contact ?? '',
    color: brief.brandColor ?? '#1F3A5F',
  };
}

export const pipelineConfig = (db: Db) => db.pipelineConfig.upsert({ where: { id: 1 }, create: {}, update: {} });

export function creditRate(
  config: { creditsPerSecond720: number; creditsPerSecond1080: number },
  resolution: ResolutionName,
) {
  return { '720p': config.creditsPerSecond720, '1080p': config.creditsPerSecond1080 }[resolution];
}

/** Charges credits and creates the job together, or does neither. */
export async function createRender(db: Db, userId: string, scriptId: string, resolution: ResolutionName) {
  const config = await pipelineConfig(db);
  if (!config.enabled) throw new VideoError('Video generation is paused. Please try again later.');

  return withUserLock(db, userId, async (tx) => {
    const script = await tx.script.findFirst({
      where: { id: scriptId, project: { userId } },
      include: { project: true },
    });
    if (!script) throw new VideoError('Script not found');
    if (!script.approvedAt) throw new VideoError('Approve the script first');

    // A paid plan sets its own limits; without one, the global daily limit applies.
    const plan = (await entitlement(tx, userId))?.plan;
    // 720p is the lowest we make, so an old plan capped at 360p still gets it.
    const planMax = plan && Math.max(720, Number.parseInt(plan.maxResolution));
    if (planMax && Number.parseInt(resolution) > planMax) throw new VideoError(`Your plan goes up to ${planMax}p`);

    const level = RESOLUTIONS[resolution];
    const running = await tx.renderJob.findFirst({ where: { scriptId, resolution: level, status: { in: ACTIVE } } });
    if (running) return running; // double click

    const [today] = await tx.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count FROM "RenderJob"
      WHERE "userId" = ${userId}::uuid AND "status" NOT IN ('FAILED', 'BLOCKED')
        AND "createdAt" >= (date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'UTC'`;
    if (today!.count >= (plan?.dailyVideoLimit ?? config.dailyRenderLimit)) throw new VideoError('You have reached today’s video limit');

    const { scenes } = script.scenes as unknown as ScriptContent;
    const cost = scenes.reduce((sum, s) => sum + s.seconds, 0) * creditRate(config, resolution);
    const job = await tx.renderJob.create({
      data: {
        userId,
        scriptId,
        resolution: level,
        creditCost: cost,
        clips: {
          create: scenes.map((s, position) => ({
            position,
            seconds: s.seconds,
            visual: s.visual,
            voiceover: s.voiceover,
            overlayText: s.overlayText,
          })),
        },
      },
    });
    if (cost > 0) {
      await applyCreditsTx(tx, { userId, delta: -cost, reason: 'RENDER_DEBIT', idempotencyKey: `render:${job.id}` });
    }
    return job;
  });
}

/** Ends an unfinished job and returns its credits. */
export async function failRender(db: Db, jobId: string, status: 'FAILED' | 'BLOCKED', error: string) {
  const { userId, creditCost, script } = await db.renderJob.findUniqueOrThrow({
    where: { id: jobId },
    include: { script: { include: { project: true } } },
  });
  await withUserLock(db, userId, async (tx) => {
    const ended = await tx.renderJob.updateMany({
      where: { id: jobId, status: { in: ACTIVE } },
      data: { status, error: error.slice(0, 500), leaseUntil: null },
    });
    if (ended.count && creditCost > 0) {
      await applyCreditsTx(tx, {
        userId,
        delta: creditCost,
        reason: 'RENDER_REFUND',
        idempotencyKey: `render-refund:${jobId}`,
      });
    }
    if (ended.count) {
      await queueEmail(tx, userId, `render:${jobId}`, videoFailed(script.project.title, script.project.id));
    }
  });
}

/** Counts a model call against Google's per-minute and per-day limits, or refuses. */
function reserveGeneration(db: Db, clipId: string, daily: number, perMinute: number): Promise<boolean> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('video-model-quota'))`;
    // Google's daily quota resets at midnight Pacific time.
    const [used] = await tx.$queryRaw<{ day: number; minute: number }[]>`
      SELECT
        count(*) FILTER (WHERE "createdAt" >= (date_trunc('day', now() AT TIME ZONE 'America/Los_Angeles') AT TIME ZONE 'America/Los_Angeles') AT TIME ZONE 'UTC')::int AS day,
        count(*) FILTER (WHERE "createdAt" >= (now() AT TIME ZONE 'UTC') - interval '1 minute')::int AS minute
      FROM "GenerationRequest" WHERE "createdAt" >= (now() AT TIME ZONE 'UTC') - interval '2 days'`;
    if (used!.day >= daily || used!.minute >= perMinute) return false;
    await tx.generationRequest.create({ data: { clipId } });
    return true;
  });
}

/**
 * Does one step of a job. Returns how many seconds until the next step is
 * wanted, or null when there is nothing more to do.
 */
export async function advanceRender(db: Db, ai: AiClient, jobId: string): Promise<number | null> {
  const claimed = await db.renderJob.updateMany({
    where: { id: jobId, status: { in: ACTIVE }, OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }] },
    data: { leaseUntil: new Date(Date.now() + LEASE_MS) },
  });
  if (!claimed.count) {
    const job = await db.renderJob.findUnique({ where: { id: jobId } });
    return job && ACTIVE.includes(job.status) ? 60 : null; // another worker has it
  }

  const release = () => db.renderJob.updateMany({ where: { id: jobId }, data: { leaseUntil: null } });
  const job = await db.renderJob.findUniqueOrThrow({
    where: { id: jobId },
    include: { clips: { orderBy: { position: 'asc' } }, script: { include: { project: true } } },
  });
  const { project } = job.script;
  const resolution = resolutionName(job.resolution);
  const clip = job.clips.find((c) => c.status !== 'COMPLETED');

  try {
    if (clip) {
      const config = await pipelineConfig(db);
      if (!(await reserveGeneration(db, clip.id, config.providerDailyLimit, config.providerPerMinuteLimit))) {
        await release();
        return QUOTA_WAIT_SECONDS;
      }
      await db.renderJob.updateMany({ where: { id: jobId, status: { in: ACTIVE } }, data: { status: 'GENERATING' } });
      await db.clip.update({ where: { id: clip.id }, data: { status: 'GENERATING', requestedAt: new Date() } });

      const assets = await db.asset.findMany({ where: { id: { in: project.assetIds }, userId: job.userId } });
      // Raw clips live under clips/, which the 30-day lifecycle rule covers; finished videos are under renders/.
      const outputKey = `clips/${job.id}/clip-${clip.position}.mp4`;
      const { providerRef } = await ai.clip({
        model: modelName(job.script.videoModel),
        style: (job.script.scenes as unknown as ScriptContent).style,
        visual: clip.visual,
        language: project.language,
        seconds: clip.seconds,
        resolution,
        aspectRatio: project.aspectRatio,
        referenceKeys: assets.map((a) => a.r2Key),
        outputKey,
      });
      await db.clip.update({ where: { id: clip.id }, data: { status: 'COMPLETED', r2Key: outputKey, providerRef } });
    } else {
      await db.renderJob.updateMany({ where: { id: jobId, status: { in: ACTIVE } }, data: { status: 'STITCHING' } });
      const outputKey = `renders/${job.id}/video.mp4`;
      await ai.stitch({
        clips: job.clips.map((c) => ({ key: c.r2Key!, overlayText: c.overlayText, voiceover: c.voiceover })),
        language: project.language,
        endCard: endCardFor(project.brief as unknown as Brief),
        resolution,
        aspectRatio: project.aspectRatio,
        outputKey,
      });
      await db.$transaction(async (tx) => {
        const done = await tx.renderJob.updateMany({
          where: { id: jobId, status: { in: ACTIVE } },
          data: { status: 'COMPLETED', outputKey, completedAt: new Date(), leaseUntil: null },
        });
        if (done.count) {
          const message = videoReady(project.title, project.id);
          await queueEmail(tx, job.userId, `render:${jobId}`, message);
        }
      });
      return null;
    }
  } catch (error) {
    if (!(error instanceof AiError)) {
      await release();
      throw error;
    }
    if (error.code === 'QUOTA') {
      await release();
      return QUOTA_WAIT_SECONDS;
    }
    if (error.code === 'BLOCKED' || error.code === 'REJECTED') {
      await failRender(db, jobId, error.code === 'BLOCKED' ? 'BLOCKED' : 'FAILED', error.message);
      return null;
    }
    const attempts = clip
      ? (await db.clip.update({ where: { id: clip.id }, data: { attempts: { increment: 1 } } })).attempts
      : (await db.renderJob.update({ where: { id: jobId }, data: { attempts: { increment: 1 } } })).attempts;
    if (attempts >= MAX_ATTEMPTS) {
      await failRender(db, jobId, 'FAILED', error.message);
      return null;
    }
    await release();
    return 30 * attempts;
  }

  await release();
  return 0;
}

export type { Brief };
