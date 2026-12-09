/**
 * The render state machine. A job is QUEUED → GENERATING (one clip per step) →
 * STITCHING → COMPLETED, or ends FAILED / BLOCKED with the credits returned.
 * Every function here is safe to run twice, because queues redeliver.
 */
import { videoFailed, videoReady } from '../email/messages.js';
import { queueEmail } from '../email/outbox.js';
import { entitlement } from '../billing/billing.js';
import { applyCreditsTx } from '../credits/credits.js';
import { lock, withUserLock, type Db } from '../db.js';
import type { Brief, ScriptContent, AiClient } from './ai-client.js';
import { AiError } from './ai-client.js';
import type { JobStatus, Resolution } from '../generated/prisma/client.js';

export class VideoError extends Error {}

export const RESOLUTIONS = { '360p': 'P360', '720p': 'P720', '1080p': 'P1080' } as const;
export type ResolutionName = keyof typeof RESOLUTIONS;
export const resolutionName = (r: Resolution) => ({ P360: '360p', P720: '720p', P1080: '1080p' })[r] as ResolutionName;

export const ACTIVE: JobStatus[] = ['QUEUED', 'GENERATING', 'STITCHING'];
const MAX_ATTEMPTS = 3;
const LEASE_MS = 30 * 60_000;
const QUOTA_WAIT_SECONDS = 600;

/** The video model makes at most 15 seconds per call. */
export function sceneLengths(totalSeconds: number): number[] {
  const count = Math.ceil(totalSeconds / 15);
  const each = Math.floor(totalSeconds / count);
  return Array.from({ length: count }, (_, i) => (i < totalSeconds % count ? each + 1 : each));
}

/** Midnight, as an instant, in the given time zone. Off by an hour on the one day clocks change. */
export function startOfDay(timeZone: string, now = new Date()): Date {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const at = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  const sinceMidnight = ((at('hour') * 60 + at('minute')) * 60 + at('second')) * 1000 + now.getMilliseconds();
  return new Date(now.getTime() - sinceMidnight);
}

export const pipelineConfig = (db: Db) => db.pipelineConfig.upsert({ where: { id: 1 }, create: {}, update: {} });

export function creditRate(
  config: { creditsPerSecond360: number; creditsPerSecond720: number; creditsPerSecond1080: number },
  resolution: ResolutionName,
) {
  return { '360p': config.creditsPerSecond360, '720p': config.creditsPerSecond720, '1080p': config.creditsPerSecond1080 }[
    resolution
  ];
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
    if (plan && Number.parseInt(resolution) > Number.parseInt(plan.maxResolution)) {
      throw new VideoError(`Your plan goes up to ${plan.maxResolution}`);
    }

    const level = RESOLUTIONS[resolution];
    const running = await tx.renderJob.findFirst({ where: { scriptId, resolution: level, status: { in: ACTIVE } } });
    if (running) return running; // double click

    if (level !== 'P360') {
      const draft = await tx.renderJob.count({ where: { scriptId, resolution: 'P360', status: 'COMPLETED' } });
      if (!draft) throw new VideoError('Create and review the 360p preview first');
    }

    const today = await tx.renderJob.count({
      where: { userId, status: { notIn: ['FAILED', 'BLOCKED'] }, createdAt: { gte: startOfDay('Asia/Kolkata') } },
    });
    if (today >= (plan?.dailyVideoLimit ?? config.dailyRenderLimit)) throw new VideoError('You have reached today’s video limit');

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
    await lock(tx, 'video-model-quota');
    // Google's daily quota resets at midnight Pacific time.
    const day = await tx.generationRequest.count({ where: { createdAt: { gte: startOfDay('America/Los_Angeles') } } });
    const minute = await tx.generationRequest.count({ where: { createdAt: { gte: new Date(Date.now() - 60_000) } } });
    if (day >= daily || minute >= perMinute) return false;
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
      const outputKey = `renders/${job.id}/clip-${clip.position}.mp4`;
      const { providerRef } = await ai.clip({
        style: (job.script.scenes as unknown as ScriptContent).style,
        visual: clip.visual,
        voiceover: clip.voiceover,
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
        clips: job.clips.map((c) => ({ key: c.r2Key!, overlayText: c.overlayText })),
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
          const message = videoReady(project.title, job.resolution === 'P360', project.id);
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
