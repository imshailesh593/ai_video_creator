import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../src/db.js';
import { CLIP_RETENTION_DAYS, deleteOldClips, lifecycleRules } from '../src/videos/retention.js';
import { LocalStorage } from '../src/videos/storage.js';

if (!/@(127\.0\.0\.1|localhost):/.test(process.env.DATABASE_URL ?? '')) {
  throw new Error('Tests only run against a local database');
}

const db = createDb();
let root: string;
let storage: LocalStorage;
const DAY = 86_400_000;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'avp-retention-'));
  storage = new LocalStorage(root, 'secret');
});
afterAll(async () => {
  await db.$disconnect();
  await rm(root, { recursive: true, force: true });
});
beforeEach(() => db.$executeRawUnsafe('TRUNCATE "User" CASCADE'));

async function jobWithClip(status: 'COMPLETED' | 'GENERATING' | 'FAILED', ageDays: number) {
  const user = await db.user.create({ data: { referralCode: randomUUID() } });
  const project = await db.videoProject.create({ data: { userId: user.id, title: 't', brief: {}, targetSeconds: 20 } });
  const script = await db.script.create({ data: { projectId: project.id, version: 1, scenes: {} } });
  const job = await db.renderJob.create({
    data: { userId: user.id, scriptId: script.id, resolution: 'P720', creditCost: 0, status, createdAt: new Date(Date.now() - ageDays * DAY) },
  });
  const key = `clips/${job.id}/clip-0.mp4`;
  await storage.put(key, Buffer.from('raw'));
  const clip = await db.clip.create({ data: { jobId: job.id, position: 0, seconds: 10, visual: 'v', voiceover: '', overlayText: '', r2Key: key } });
  return { clip, key };
}
const exists = (key: string) => stat(storage.path(key)).then(() => true, () => false);

describe('30-day clip retention', () => {
  it('deletes raw clips older than 30 days and forgets their keys', async () => {
    const old = await jobWithClip('COMPLETED', CLIP_RETENTION_DAYS + 1);
    expect(await deleteOldClips(db, storage)).toEqual({ deleted: 1 });
    expect(await exists(old.key)).toBe(false);
    expect((await db.clip.findUniqueOrThrow({ where: { id: old.clip.id } })).r2Key).toBeNull();
  });

  it('keeps recent clips, and clips of a video still being made', async () => {
    const recent = await jobWithClip('COMPLETED', CLIP_RETENTION_DAYS - 1);
    const busy = await jobWithClip('GENERATING', 90);
    expect(await deleteOldClips(db, storage)).toEqual({ deleted: 0 });
    expect(await exists(recent.key)).toBe(true);
    expect(await exists(busy.key)).toBe(true);
  });

  it('also clears clips of failed videos, and is safe to run twice or when the file is already gone', async () => {
    const failed = await jobWithClip('FAILED', 45);
    await rm(storage.path(failed.key));
    expect(await deleteOldClips(db, storage)).toEqual({ deleted: 1 });
    expect(await deleteOldClips(db, storage)).toEqual({ deleted: 0 });
  });

  it('leaves the finished video alone', async () => {
    await jobWithClip('COMPLETED', 60);
    await storage.put('renders/final/video.mp4', Buffer.from('final'));
    await deleteOldClips(db, storage);
    expect(await exists('renders/final/video.mp4')).toBe(true);
  });

  it('tells R2 to expire only clips/ after 30 days', () => {
    expect(lifecycleRules()[0]).toMatchObject({ Filter: { Prefix: 'clips/' }, Expiration: { Days: 30 } });
  });
});
