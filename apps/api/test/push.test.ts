import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createDb } from '../src/db.js';
import { queueEmail } from '../src/email/outbox.js';
import { videoReady } from '../src/email/messages.js';
import { flushPush } from '../src/push/push.js';
import { FcmSender, type PushMessage, type PushSender } from '../src/push/sender.js';

if (!/@(127\.0\.0\.1|localhost):/.test(process.env.DATABASE_URL ?? '')) {
  throw new Error('Tests only run against a local database');
}
process.env.AUTH_RATE_LIMIT = '1000';

class Phones implements PushSender {
  readonly mode = 'console' as const;
  sent: PushMessage[] = [];
  gone = new Set<string>();
  broken = new Set<string>();
  async send(message: PushMessage) {
    if (this.broken.has(message.token)) throw new Error('FCM down');
    if (this.gone.has(message.token)) return 'gone' as const;
    this.sent.push(message);
    return 'sent' as const;
  }
}

const db = createDb();
const phones = new Phones();
const mail: string[] = [];
let app: Awaited<ReturnType<typeof createApp>>;
let base: string;

beforeAll(async () => {
  app = await createApp({
    push: phones,
    email: { mode: 'console', send: async (message) => void mail.push(message.text) },
   queue: { enqueue: async () => {} } });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
});
afterAll(async () => {
  await app.close();
  await db.$disconnect();
});
beforeEach(async () => {
  await db.$executeRawUnsafe('TRUNCATE "User", "AuditLog" CASCADE');
  phones.sent = [];
  phones.gone.clear();
  phones.broken.clear();
});

async function call(method: string, path: string, body: object, token?: string) {
  const response = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function customer(email = 'owner@example.com') {
  const { body } = await call('POST', '/auth/register', { email, name: 'Shop Owner', password: 'correct-horse-battery' });
  const user = await db.user.findUniqueOrThrow({ where: { email } });
  return { id: user.id, access: body.accessToken as string };
}

const phone = (name: string) => name.padEnd(40, '-');
const add = (access: string, name: string) => call('PUT', '/me/devices', { token: phone(name) }, access);
const tell = (userId: string, key: string = randomUUID()) => queueEmail(db, userId, key, videoReady('Diwali sale', 'p1'));
/** Pretend the retry delay has passed. */
const later = () => db.push.updateMany({ data: { nextAttemptAt: new Date() } });
const tokens = async () => (await db.deviceToken.findMany({ orderBy: { fcmToken: 'asc' } })).map((d) => d.fcmToken.replaceAll('-', ''));

describe('app alerts', () => {
  it('needs a signed-in customer', async () => {
    expect((await call('PUT', '/me/devices', { token: phone('a') })).status).toBe(401);
  });

  it('reaches every phone once, and opens the right screen', async () => {
    const user = await customer();
    expect((await add(user.access, 'a')).status).toBe(204);
    await add(user.access, 'b');
    await tell(user.id, 'render:1');
    await tell(user.id, 'render:1');

    expect(await flushPush(db, phones)).toEqual({ sent: 1, failed: 0 });
    expect(phones.sent).toHaveLength(2);
    expect(phones.sent[0]).toMatchObject({ title: 'Your video is ready', screen: 'videos/p1' });
    await later();
    await flushPush(db, phones);
    expect(phones.sent).toHaveLength(2);
  });

  it('saves nothing for a customer without the app', async () => {
    const user = await customer();
    await tell(user.id);
    expect(await db.push.count()).toBe(0);
  });

  it('moves a shared phone to whoever signed in last, and only its owner can remove it', async () => {
    const first = await customer();
    const second = await customer('other@example.com');
    await add(first.access, 'a');
    await add(second.access, 'a');
    await tell(first.id);
    expect(await db.push.count()).toBe(0);

    await call('DELETE', '/me/devices', { token: phone('a') }, first.access);
    expect(await tokens()).toEqual(['a']);
    expect((await call('DELETE', '/me/devices', { token: phone('a') }, second.access)).status).toBe(204);
    expect(await tokens()).toEqual([]);
  });

  it('keeps the ten most recent phones', async () => {
    const user = await customer();
    for (let i = 10; i < 22; i++) await add(user.access, `d${i}`);
    expect(await tokens()).toHaveLength(10);
    expect(await tokens()).not.toContain('d10');
  });

  it('forgets a phone that removed the app', async () => {
    const user = await customer();
    await add(user.access, 'a');
    await add(user.access, 'b');
    phones.gone.add(phone('a'));
    await tell(user.id);
    await flushPush(db, phones);
    expect(await tokens()).toEqual(['b']);
  });

  it('retries when no phone got it, but never rings one twice', async () => {
    const user = await customer();
    await add(user.access, 'a');
    phones.broken.add(phone('a'));
    await tell(user.id);
    expect(await flushPush(db, phones)).toEqual({ sent: 0, failed: 1 });
    phones.broken.clear();
    expect(await flushPush(db, phones)).toEqual({ sent: 0, failed: 0 }); // too soon
    await later();
    expect(await flushPush(db, phones)).toEqual({ sent: 1, failed: 0 });
    expect(phones.sent).toHaveLength(1);
  });

  it('stops alerting after a password reset signs every phone out', async () => {
    const user = await customer();
    await add(user.access, 'a');
    await call('POST', '/auth/forgot-password', { email: 'owner@example.com' });
    const token = /#token=([\w-]+)/.exec(mail.at(-1)!)![1];
    expect((await call('POST', '/auth/reset-password', { token, password: 'a-brand-new-password' })).status).toBe(204);
    expect(await tokens()).toEqual([]);
  });
});

describe('Firebase', () => {
  const message = { token: 't', title: 'Title', body: 'Body', screen: 'billing' };
  const answering = (status: number, body: unknown) => {
    const seen: unknown[] = [];
    const sender = new FcmSender('my-project', async () => 'access', async (url, access, sent) => {
      seen.push({ url, access, sent });
      return { status, body };
    });
    return { sender, seen };
  };

  it('sends in the FCM v1 format', async () => {
    const { sender, seen } = answering(200, { name: 'projects/my-project/messages/1' });
    expect(await sender.send(message)).toBe('sent');
    expect(seen[0]).toEqual({
      url: 'https://fcm.googleapis.com/v1/projects/my-project/messages:send',
      access: 'access',
      sent: { message: { token: 't', notification: { title: 'Title', body: 'Body' }, data: { screen: 'billing' }, android: { priority: 'HIGH' } } },
    });
  });

  it('only reports a phone as gone when Firebase says it is unregistered', async () => {
    const unregistered = { error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } };
    expect(await answering(404, unregistered).sender.send(message)).toBe('gone');
    await expect(answering(404, { error: { status: 'NOT_FOUND' } }).sender.send(message)).rejects.toThrow('404');
    await expect(answering(503, null).sender.send(message)).rejects.toThrow('503');
  });
});
