import 'dotenv/config';
import { createApp } from './app.js';
import { config } from './config.js';
import type { Db } from './db.js';
import { flushEmails } from './email/outbox.js';
import type { EmailSender } from './email/sender.js';
import { DB, EMAIL } from './http/tokens.js';

const app = await createApp();
const { PORT, QUEUE } = config();
await app.listen(PORT, '0.0.0.0');
console.log(`API listening on :${PORT}`);

// Without Cloud Scheduler, the process sends its own queued emails.
if (QUEUE === 'local') {
  const db = app.get<Db>(DB);
  const sender = app.get<EmailSender>(EMAIL);
  setInterval(() => flushEmails(db, sender).catch((error) => console.error('email sweep', error)), 10_000).unref();
}
