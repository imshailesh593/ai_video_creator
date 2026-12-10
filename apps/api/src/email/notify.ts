import type { Db } from '../db.js';
import { flushPush } from '../push/push.js';
import type { PushSender } from '../push/sender.js';
import { flushEmails } from './outbox.js';
import type { EmailSender } from './sender.js';

/** One scheduled job sends both, so a phone alert needs no extra Cloud Scheduler entry. */
export async function flushNotifications(db: Db, email: EmailSender, push: PushSender) {
  return { email: await flushEmails(db, email), push: await flushPush(db, push) };
}
