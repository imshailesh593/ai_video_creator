import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { applyCredits } from '../src/credits/credits.js';
import { createDb } from '../src/db.js';
import { AiError, type AiClient, type ClipInput } from '../src/videos/ai-client.js';
import { advanceRender, createRender, sceneLengths } from '../src/videos/pipeline.js';

if (!/@(127\.0\.0\.1|localhost):/.test(process.env.DATABASE_URL ?? '')) {
  throw new Error('Tests only run against a local database');
}

class StubAi implements AiClient {
  clips: ClipInput[] = [];
  stitches = 0;
  stitched: { clips: { voiceover: string }[]; language: string; endCard: unknown }[] = [];
  fail: AiError | null = null;
  delayMs = 0;
  storageDir = '';

  async script(_brief: unknown, _language: string, sceneSeconds: number[]) {
    return {
      style: 'warm',
      scenes: sceneSeconds.map((seconds) => ({ visual: 'a shop', voiceover: 'hello', overlayText: 'Hi', seconds })),
    };
  }
  async clip(input: ClipInput) {
    this.clips.push(input);
    await new Promise((r) => setTimeout(r, this.delayMs));
    if (this.fail) throw this.fail;
    return { providerRef: 'ref' };
  }
  async stitch(input: { outputKey: string; clips: { voiceover: string }[]; language: string; endCard: unknown }) {
    this.stitches++;
    this.stitched.push(input);
    if (this.storageDir) {
      const file = join(this.storageDir, input.outputKey);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, 'video-bytes');
    }
  }
}

const db = createDb();
const ai = new StubAi();
const queued: string[] = [];
let app: Awaited<ReturnType<typeof createApp>>;
let base: string;

beforeAll(async () => {
  process.env.STORAGE_DIR = await mkdtemp(join(tmpdir(), 'avp-test-'));
  process.env.AUTH_RATE_LIMIT = '1000';
  ai.storageDir = process.env.STORAGE_DIR;
  app = await createApp({ ai, queue: { enqueue: async (id) => void queued.push(id) } });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
});
afterAll(async () => {
  await app.close();
  await db.$disconnect();
  await rm(process.env.STORAGE_DIR!, { recursive: true, force: true });
});
beforeEach(async () => {
  await db.$executeRawUnsafe(
    'TRUNCATE "User", "PipelineConfig", "GenerationRequest", "AuditLog", "ReferralConfig", "Plan", "InvoiceSettings", "InvoiceCounter" CASCADE',
  );
  ai.clips = [];
  ai.stitches = 0;
  ai.stitched = [];
  ai.fail = null;
  ai.delayMs = 0;
});

async function scriptFor(userId: string, seconds = 30) {
  const project = await db.videoProject.create({
    data: { userId, title: 't', brief: {}, targetSeconds: seconds },
  });
  return db.script.create({
    data: {
      projectId: project.id,
      version: 1,
      approvedAt: new Date(),
      scenes: await ai.script(null, 'en', sceneLengths(seconds)),
    },
  });
}

async function setup(credits = 500) {
  const user = await db.user.create({ data: { referralCode: randomUUID() } });
  await applyCredits(db, { userId: user.id, delta: credits, reason: 'PLAN_GRANT', idempotencyKey: randomUUID() });
  return { user, script: await scriptFor(user.id) };
}

const balance = async (userId: string) => (await db.creditWallet.findUniqueOrThrow({ where: { userId } })).balance;
const job = (id: string) => db.renderJob.findUniqueOrThrow({ where: { id } });

async function drive(id: string) {
  for (let i = 0; i < 20; i++) if ((await advanceRender(db, ai, id)) !== 0) return;
}

describe('creating a render', () => {
  it('splits videos into clips of 15 seconds or less', () => {
    expect(sceneLengths(15)).toEqual([15]);
    expect(sceneLengths(20)).toEqual([10, 10]);
    expect(sceneLengths(25)).toEqual([13, 12]);
    expect(sceneLengths(30)).toEqual([15, 15]);
    expect(sceneLengths(45)).toEqual([15, 15, 15]);
    expect(sceneLengths(60)).toEqual([15, 15, 15, 15]);
    expect(sceneLengths(50)).toEqual([13, 13, 12, 12]);
    // Veo 3.1 Lite makes clips of 8 seconds at most.
    expect(sceneLengths(15, 8)).toEqual([8, 7]);
    expect(sceneLengths(20, 8)).toEqual([7, 7, 6]);
    expect(sceneLengths(30, 8)).toEqual([8, 8, 7, 7]);
  });

  it('charges once for a double click', async () => {
    const { user, script } = await setup();
    const [a, b] = await Promise.all([
      createRender(db, user.id, script.id, '720p'),
      createRender(db, user.id, script.id, '720p'),
    ]);
    expect(a.id).toBe(b.id);
    expect(await balance(user.id)).toBe(410); // 30 s × 3
  });

  it('creates nothing without enough credits', async () => {
    const { user, script } = await setup(10);
    await expect(createRender(db, user.id, script.id, '720p')).rejects.toThrow('Not enough credits');
    expect(await db.renderJob.count()).toBe(0);
  });

  it('goes straight to HD, and someone else’s script is invisible', async () => {
    const { user, script } = await setup();
    const stranger = await setup();
    await expect(createRender(db, stranger.user.id, script.id, '720p')).rejects.toThrow('not found');
    await expect(createRender(db, user.id, script.id, '720p')).resolves.toMatchObject({ creditCost: 90, resolution: 'P720' });
  });

  it('enforces the daily limit', async () => {
    const { user, script } = await setup();
    await db.pipelineConfig.create({ data: { dailyRenderLimit: 1 } });
    await createRender(db, user.id, script.id, '720p');
    const second = await scriptFor(user.id);
    await expect(createRender(db, user.id, second.id, '720p')).rejects.toThrow('limit');
  });
});

describe('running a render', () => {
  it('generates each clip, stitches once and completes', async () => {
    const { user, script } = await setup();
    const { id } = await createRender(db, user.id, script.id, '720p');
    await drive(id);
    expect(await job(id)).toMatchObject({ status: 'COMPLETED', outputKey: `renders/${id}/video.mp4` });
    expect(ai.clips).toHaveLength(2);
    expect(ai.stitches).toBe(1);
    // The words to be spoken go to the stitch step, where they are turned into speech.
    expect(ai.stitched[0]).toMatchObject({ language: 'en', clips: [{ voiceover: 'hello' }, { voiceover: 'hello' }] });
    expect(ai.clips.every((c) => !('voiceover' in c))).toBe(true);
    expect(await advanceRender(db, ai, id)).toBeNull();
    expect(ai.stitches).toBe(1);
  });

  it('does not pay twice when a task is delivered twice at once', async () => {
    const { user, script } = await setup();
    const { id } = await createRender(db, user.id, script.id, '720p');
    ai.delayMs = 300;
    const results = await Promise.all([advanceRender(db, ai, id), advanceRender(db, ai, id)]);
    expect(ai.clips).toHaveLength(1);
    expect(results.sort()).toEqual([0, 60]);
  });

  it('refunds a content block', async () => {
    const { user, script } = await setup();
    const { id } = await createRender(db, user.id, script.id, '720p');
    ai.fail = new AiError('BLOCKED', 'nope');
    await drive(id);
    expect((await job(id)).status).toBe('BLOCKED');
    expect(await balance(user.id)).toBe(500);
  });

  it('retries a temporary failure three times, then refunds', async () => {
    const { user, script } = await setup();
    const { id } = await createRender(db, user.id, script.id, '720p');
    ai.fail = new AiError('TRANSIENT', 'timeout');
    expect(await advanceRender(db, ai, id)).toBe(30);
    expect(await advanceRender(db, ai, id)).toBe(60);
    expect(await advanceRender(db, ai, id)).toBeNull();
    expect((await job(id)).status).toBe('FAILED');
    expect(await balance(user.id)).toBe(500);
  });

  it('waits out Google quota without giving up', async () => {
    const { user, script } = await setup();
    const { id } = await createRender(db, user.id, script.id, '720p');
    ai.fail = new AiError('QUOTA', '429');
    for (let i = 0; i < 5; i++) expect(await advanceRender(db, ai, id)).toBe(600);
    expect((await job(id)).status).toBe('GENERATING');
    ai.fail = null;
    await drive(id);
    expect((await job(id)).status).toBe('COMPLETED');
  });

  it('does not call the model once our own daily count is used up', async () => {
    const { user, script } = await setup();
    await db.pipelineConfig.create({ data: { providerDailyLimit: 1 } });
    const { id } = await createRender(db, user.id, script.id, '720p');
    expect(await advanceRender(db, ai, id)).toBe(0);
    expect(await advanceRender(db, ai, id)).toBe(600);
    expect(ai.clips).toHaveLength(1);
  });
});

describe('video API', () => {
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const binary = Buffer.isBuffer(body);
    const response = await fetch(base + path, {
      method,
      headers: { ...(binary ? {} : { 'content-type': 'application/json' }), ...headers },
      body: binary ? new Uint8Array(body) : body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : text };
  };
  const signUp = async (email: string) => {
    const response = await call('POST', '/auth/register', { email, name: 'Test', password: 'correct-horse-battery' });
    return { authorization: `Bearer ${response.body.accessToken}` };
  };

  it('goes from brief to a signed download link', async () => {
    const auth = await signUp('maker@example.com');
    const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(32)]);
    const asset = await call('POST', '/assets', png, { ...auth, 'content-type': 'image/png' });
    expect(asset.status).toBe(201);
    const fake = await call('POST', '/assets', Buffer.from('<svg/>'), { ...auth, 'content-type': 'image/png' });
    expect(fake.status).toBe(400);

    const brief = { businessName: 'Sai Sweets', businessType: 'sweet shop', offer: 'Fresh pedha every morning', language: 'mr', aspectRatio: '9:16' };
    for (const targetSeconds of [10, 45, 60]) {
      expect((await call('POST', '/projects', { ...brief, targetSeconds }, auth)).status).toBe(400);
    }
    expect((await call('POST', '/projects', { ...brief, targetSeconds: 20 }, auth)).status).toBe(201);
    expect((await call('POST', '/projects', { ...brief, targetSeconds: 20, brandColor: 'red;x' }, auth)).status).toBe(400);

    const created = await call('POST', '/projects', {
      businessName: 'Sai Sweets', businessType: 'sweet shop', offer: 'Fresh pedha every morning',
      language: 'mr', targetSeconds: 30, aspectRatio: '9:16', assetIds: [asset.body.id],
    }, auth);
    const at = `/projects/${created.body.id}`;
    expect((await call('POST', `${at}/script`, {}, auth)).status).toBe(201);
    expect((await call('POST', `${at}/renders`, { resolution: '720p' }, auth)).body.message).toContain('Approve');
    expect((await call('POST', `${at}/script/approve`, {}, auth)).status).toBe(200);
    expect((await call('POST', `${at}/renders`, { resolution: '720p' }, auth)).body.message).toContain('credits');

    const me = await call('GET', '/me', undefined, auth);
    await applyCredits(db, { userId: me.body.id, delta: 100, reason: 'PLAN_GRANT', idempotencyKey: randomUUID() });
    const render = await call('POST', `${at}/renders`, { resolution: '720p' }, auth);
    expect(queued.at(-1)).toBe(render.body.id);

    const other = await signUp('other@example.com');
    expect((await call('GET', at, undefined, other)).status).toBe(404);

    const task = { jobId: render.body.id };
    expect((await call('POST', '/internal/tasks/render', task, { 'x-task-secret': 'wrong' })).status).toBe(403);
    for (let i = 0; i < 3; i++) {
      await call('POST', '/internal/tasks/render', task, { 'x-task-secret': process.env.TASK_SECRET! });
    }
    expect(ai.clips[0]!.referenceKeys).toHaveLength(1);

    // The closing card gets the business name, with the default colour, unless it was turned off.
    expect(ai.stitched.at(-1)!.endCard).toEqual({ title: 'Sai Sweets', tagline: '', contact: '', color: '#1F3A5F' });
    const [done] = (await call('GET', at, undefined, auth)).body.renders;
    expect(done.status).toBe('COMPLETED');
    expect(await call('GET', done.videoUrl)).toMatchObject({ status: 200, body: 'video-bytes' });
    expect((await call('GET', done.videoUrl.replace('video.mp4', 'clip-0.mp4'))).status).toBe(404);
  });

  it('keeps the model a script was written for, even if the admin switches later', async () => {
    const auth = await signUp('router@example.com');
    const me = await call('GET', '/me', undefined, auth);
    await applyCredits(db, { userId: me.body.id, delta: 500, reason: 'PLAN_GRANT', idempotencyKey: randomUUID() });
    await db.pipelineConfig.upsert({ where: { id: 1 }, create: { videoModel: 'VEO' }, update: { videoModel: 'VEO' } });

    const created = await call('POST', '/projects', {
      businessName: 'Sai Sweets', businessType: 'sweet shop', offer: 'Fresh pedha every morning',
      language: 'en', targetSeconds: 20, aspectRatio: '9:16', assetIds: [],
    }, auth);
    const at = `/projects/${created.body.id}`;
    await call('POST', `${at}/script`, {}, auth);
    const first = (await call('GET', at, undefined, auth)).body.script;
    expect(first.scenes.map((x: { seconds: number }) => x.seconds)).toEqual([7, 7, 6]);

    await db.pipelineConfig.update({ where: { id: 1 }, data: { videoModel: 'OMNI' } });
    const edit = { style: first.style, scenes: first.scenes.map(({ seconds, ...rest }: { seconds: number }) => rest) };
    expect((await call('PUT', `${at}/script`, edit, auth)).status).toBe(200);
    expect((await call('PUT', `${at}/script`, { ...edit, scenes: edit.scenes.slice(0, 2) }, auth)).status).toBe(400);
    const wordy = { ...edit, scenes: edit.scenes.map((x: object, i: number) => (i ? x : { ...x, voiceover: 'word '.repeat(11) })) };
    expect((await call('PUT', `${at}/script`, wordy, auth)).body.message).toContain('Scene 1: the voiceover is too long');
    await call('POST', `${at}/script/approve`, {}, auth);

    const render = await call('POST', `${at}/renders`, { resolution: '720p' }, auth);
    await drive(render.body.id);
    expect(ai.stitched.at(-1)!.endCard).toMatchObject({ title: 'Sai Sweets' });
    expect(ai.clips.map((c) => [c.model, c.seconds])).toEqual([['veo', 7], ['veo', 7], ['veo', 6]]);

    await call('POST', `${at}/script`, {}, auth); // a new script uses today's setting
    const fresh = (await call('GET', at, undefined, auth)).body.script;
    expect(fresh.scenes.map((x: { seconds: number }) => x.seconds)).toEqual([10, 10]);
  });
});
