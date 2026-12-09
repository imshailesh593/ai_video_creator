// Usage (daily, from a scheduler): npm run backup
// Needs pg_dump on the machine (PG_DUMP_PATH if it is not on PATH) and BACKUP_KEY.
import 'dotenv/config';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { LocalBackupStore, pgDump, R2BackupStore, runBackup } from '../backup/backup.js';
import { parseBackupKey } from '../backup/crypto.js';
import { createDb } from '../db.js';

const env = z
  .object({
    DATABASE_URL: z.string().min(1),
    BACKUP_KEY: z.string().min(1),
    BACKUP_KEEP: z.coerce.number().int().min(2).default(35),
    PG_DUMP_PATH: z.string().default('pg_dump'),
    STORAGE: z.enum(['local', 'r2']).default('local'),
    BACKUP_DIR: z.string().default(fileURLToPath(new URL('../../../../.backups', import.meta.url))),
    R2_ACCOUNT_ID: z.string().default(''),
    R2_ACCESS_KEY_ID: z.string().default(''),
    R2_SECRET_ACCESS_KEY: z.string().default(''),
    R2_BACKUP_BUCKET: z.string().default(''),
  })
  .parse(process.env);

if (env.STORAGE === 'r2' && !(env.R2_BACKUP_BUCKET && env.R2_ACCOUNT_ID && env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY)) {
  throw new Error('STORAGE=r2 needs R2_BACKUP_BUCKET, R2_ACCOUNT_ID, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY');
}
const store =
  env.STORAGE === 'r2'
    ? new R2BackupStore(env.R2_BACKUP_BUCKET, env.R2_ACCOUNT_ID, env.R2_ACCESS_KEY_ID, env.R2_SECRET_ACCESS_KEY)
    : new LocalBackupStore(env.BACKUP_DIR);

const result = await runBackup({
  dump: pgDump(env.DATABASE_URL, env.PG_DUMP_PATH),
  store,
  key: parseBackupKey(env.BACKUP_KEY),
  keep: env.BACKUP_KEEP,
});
const db = createDb();
await db.backupRun.create({ data: { name: result.name, bytes: result.bytes } });
await db.$disconnect();
console.log(`Backup ${result.name} stored (${result.bytes} bytes), ${result.pruned} old ones removed`);
