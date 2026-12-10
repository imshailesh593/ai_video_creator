import 'dotenv/config';
import { recordTask } from './admin/tasks.js';
import { createApp } from './app.js';
import { config } from './config.js';
import type { Db } from './db.js';
import { flushNotifications } from './email/notify.js';
import type { EmailSender } from './email/sender.js';
import type { PushSender } from './push/sender.js';
import { DB, EMAIL, PUSH, STORAGE } from './http/tokens.js';
import { deleteOldClips } from './videos/retention.js';
import type { Storage } from './videos/storage.js';

const app = await createApp();
const { PORT, QUEUE } = config();
await app.listen(PORT, '0.0.0.0');
console.log(`API listening on :${PORT}`);

// Without Cloud Scheduler, the process sends its own queued notifications.
if (QUEUE === 'local') {
  const db = app.get<Db>(DB);
  const sender = app.get<EmailSender>(EMAIL);
  const push = app.get<PushSender>(PUSH);
  setInterval(
    () => recordTask(db, 'email-sync', () => flushNotifications(db, sender, push)).catch((error) => console.error('email sweep', error)),
    10_000,
  ).unref();
  const storage = app.get<Storage>(STORAGE);
  const clean = () => recordTask(db, 'cleanup', () => deleteOldClips(db, storage)).catch((error) => console.error('clip cleanup', error));
  setInterval(clean, 6 * 3_600_000).unref();
  void clean();
}
