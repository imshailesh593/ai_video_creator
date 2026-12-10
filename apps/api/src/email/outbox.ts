/**
 * Notification emails are saved in the same transaction as the event they report
 * and sent later, so a mail outage never blocks money or videos. Delivery is at
 * least once. Never queue anything secret here: reset links are sent directly.
 */
import type { Db, Tx } from '../db.js';
import { queuePush, type Alert } from '../push/push.js';
import type { EmailSender } from './sender.js';

const RETRY_MINUTES = [1, 5, 30, 120, 720];
/** News older than this is not worth sending. */
const STALE_MS = 2 * 86_400_000;

/** Queuing the same `key` again does nothing. A message with `push` also alerts the customer's phones. */
export async function queueEmail(tx: Tx, userId: string, key: string, message: { subject: string; text: string; push?: Alert }) {
  await tx.email.createMany({
    data: [{ userId, dedupeKey: key, subject: message.subject, body: message.text }],
    skipDuplicates: true,
  });
  if (message.push) await queuePush(tx, userId, key, message.subject, message.push);
}

export async function flushEmails(db: Db, sender: EmailSender, limit = 50) {
  const result = { sent: 0, failed: 0 };
  if (sender.mode === 'off') return result;

  const due = await db.email.findMany({
    where: {
      sentAt: null,
      attempts: { lt: RETRY_MINUTES.length },
      nextAttemptAt: { lte: new Date() },
      createdAt: { gt: new Date(Date.now() - STALE_MS) },
    },
    include: { user: { select: { email: true } } },
    orderBy: { createdAt: 'asc' },
    take: limit,
  });

  for (const email of due) {
    if (!email.user.email) continue;
    // Claiming first stops two sweeps from sending the same row.
    const claimed = await db.email.updateMany({
      where: { id: email.id, attempts: email.attempts, sentAt: null },
      data: {
        attempts: { increment: 1 },
        nextAttemptAt: new Date(Date.now() + RETRY_MINUTES[email.attempts]! * 60_000),
      },
    });
    if (!claimed.count) continue;
    try {
      await sender.send({ to: email.user.email, subject: email.subject, text: email.body });
      await db.email.update({ where: { id: email.id }, data: { sentAt: new Date() } });
      result.sent++;
    } catch (error) {
      console.error(`email ${email.id} not sent`, error);
      result.failed++;
    }
  }
  return result;
}
