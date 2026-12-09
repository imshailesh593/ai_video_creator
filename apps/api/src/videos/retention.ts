import type { Db } from '../db.js';
import { ACTIVE } from './pipeline.js';
import type { Storage } from './storage.js';

/** Raw clips are only needed to build the video, so they go after this long. */
export const CLIP_RETENTION_DAYS = 30;

/**
 * Deletes the raw clips of videos made more than 30 days ago and forgets their keys.
 * The R2 lifecycle rule on `clips/` does the same in production; this also covers local
 * storage and keeps the database honest. Safe to run twice.
 */
export async function deleteOldClips(db: Db, storage: Storage, now = new Date(), limit = 500) {
  const cutoff = new Date(now.getTime() - CLIP_RETENTION_DAYS * 86_400_000);
  const clips = await db.clip.findMany({
    where: { r2Key: { not: null }, job: { createdAt: { lt: cutoff }, status: { notIn: ACTIVE } } },
    select: { id: true, r2Key: true },
    take: limit,
  });
  let deleted = 0;
  for (const clip of clips) {
    await storage.delete(clip.r2Key!);
    await db.clip.update({ where: { id: clip.id }, data: { r2Key: null } });
    deleted++;
  }
  return { deleted };
}

/** The R2 bucket rules that delete raw clips after 30 days even if the API is down. */
export const lifecycleRules = () => [
  { ID: 'expire-raw-clips', Status: 'Enabled' as const, Filter: { Prefix: 'clips/' }, Expiration: { Days: CLIP_RETENTION_DAYS } },
  { ID: 'abort-stale-uploads', Status: 'Enabled' as const, Filter: { Prefix: '' }, AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 } },
];
