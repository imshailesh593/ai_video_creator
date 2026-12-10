/** Alerts to the mobile app. They follow the email outbox: saved with the event, sent afterwards. */
import type { Db, Tx } from '../db.js';
import type { PushSender } from './sender.js';

const RETRY_MINUTES = [1, 5, 30, 120];
/** An alert this old would only confuse. */
const STALE_MS = 86_400_000;
const MAX_DEVICES = 10;

export interface Alert {
  body: string;
  screen: string;
}

/** A phone that signs into a second account stops getting the first one's alerts. */
export async function saveDevice(db: Db, userId: string, fcmToken: string, platform: string) {
  // createdAt is when the phone last checked in, which decides who is dropped at the limit.
  const data = { userId, platform, createdAt: new Date() };
  await db.deviceToken.upsert({ where: { fcmToken }, create: { fcmToken, ...data }, update: data });
  const extra = await db.deviceToken.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, skip: MAX_DEVICES });
  if (extra.length) await db.deviceToken.deleteMany({ where: { id: { in: extra.map((d) => d.id) } } });
}

export async function removeDevice(db: Db, userId: string, token: string) {
  await db.deviceToken.deleteMany({ where: { fcmToken: token, userId } });
}

/** Queuing the same `key` again does nothing. Nothing is saved for customers without the app. */
export async function queuePush(tx: Tx, userId: string, key: string, title: string, alert: Alert) {
  if (!(await tx.deviceToken.count({ where: { userId } }))) return;
  await tx.push.createMany({ data: [{ userId, dedupeKey: key, title, ...alert }], skipDuplicates: true });
}

export async function flushPush(db: Db, sender: PushSender, limit = 50) {
  const result = { sent: 0, failed: 0 };
  if (sender.mode === 'off') return result;

  const due = await db.push.findMany({
    where: {
      sentAt: null,
      attempts: { lt: RETRY_MINUTES.length },
      nextAttemptAt: { lte: new Date() },
      createdAt: { gt: new Date(Date.now() - STALE_MS) },
    },
    include: { user: { select: { status: true, deviceTokens: { select: { fcmToken: true } } } } },
    orderBy: { createdAt: 'asc' },
    take: limit,
  });

  for (const push of due) {
    if (push.user.status !== 'ACTIVE') continue;
    const claimed = await db.push.updateMany({
      where: { id: push.id, attempts: push.attempts, sentAt: null },
      data: { attempts: { increment: 1 }, nextAttemptAt: new Date(Date.now() + RETRY_MINUTES[push.attempts]! * 60_000) },
    });
    if (!claimed.count) continue;

    let delivered = 0;
    let failed = 0;
    for (const { fcmToken: token } of push.user.deviceTokens) {
      try {
        const outcome = await sender.send({ token, title: push.title, body: push.body, screen: push.screen });
        if (outcome === 'sent') delivered++;
        else await db.deviceToken.deleteMany({ where: { fcmToken: token } });
      } catch (error) {
        console.error(`push ${push.id} not sent`, error);
        failed++;
      }
    }
    // Retry only if nobody got it, so one bad device cannot make the others ring again.
    if (delivered || !failed) await db.push.update({ where: { id: push.id }, data: { sentAt: new Date() } });
    if (delivered) result.sent++;
    else if (failed) result.failed++;
  }
  return result;
}
