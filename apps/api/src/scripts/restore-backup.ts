// Usage: npm run restore-backup -- <backup name or local file> <output file>
// Decrypts a backup into a pg_dump file. It does not touch any database; restore it yourself with
//   pg_restore --clean --if-exists --no-owner --dbname "$DATABASE_URL" <output file>
import 'dotenv/config';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalBackupStore, R2BackupStore } from '../backup/backup.js';
import { decryptFile, parseBackupKey } from '../backup/crypto.js';

const [source, output] = process.argv.slice(2);
if (!source || !output) throw new Error('Usage: npm run restore-backup -- <backup name or file> <output file>');
const key = parseBackupKey(process.env.BACKUP_KEY ?? '');

let encrypted = source;
if (!existsSync(source)) {
  const r2 = process.env.STORAGE === 'r2';
  const store = r2
    ? new R2BackupStore(
        process.env.R2_BACKUP_BUCKET ?? '', process.env.R2_ACCOUNT_ID ?? '',
        process.env.R2_ACCESS_KEY_ID ?? '', process.env.R2_SECRET_ACCESS_KEY ?? '',
      )
    : new LocalBackupStore(process.env.BACKUP_DIR ?? fileURLToPath(new URL('../../../../.backups', import.meta.url)));
  encrypted = join(tmpdir(), `restore-${Date.now()}.enc`);
  await store.get(source, encrypted);
}
await decryptFile(encrypted, output, key);
console.log(`Decrypted to ${output}`);
