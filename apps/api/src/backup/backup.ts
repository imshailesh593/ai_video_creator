import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, rm, stat, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import { encryptFile } from './crypto.js';

export interface BackupStore {
  put(name: string, file: string): Promise<void>;
  get(name: string, target: string): Promise<void>;
  list(): Promise<string[]>;
  delete(name: string): Promise<void>;
}

const NAME = /^avp-\d{8}T\d{6}Z\.dump\.enc$/;

export const backupName = (now: Date) => `avp-${now.toISOString().replace(/[-:]/g, '').slice(0, 15)}Z.dump.enc`;

export class LocalBackupStore implements BackupStore {
  constructor(private readonly dir: string) {}

  async put(name: string, file: string) {
    await mkdir(this.dir, { recursive: true });
    await copyFile(file, join(this.dir, name));
  }
  get(name: string, target: string) {
    return copyFile(join(this.dir, name), target);
  }
  async list() {
    return (await readdir(this.dir).catch(() => [])).filter((n) => NAME.test(n));
  }
  delete(name: string) {
    return unlink(join(this.dir, name));
  }
}

/** A private R2 bucket, separate from the one that holds customers' videos. */
export class R2BackupStore implements BackupStore {
  private readonly client: S3Client;

  constructor(
    private readonly bucket: string,
    account: string,
    accessKeyId: string,
    secretAccessKey: string,
  ) {
    this.client = new S3Client({
      region: 'auto',
      endpoint: `https://${account}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId, secretAccessKey },
    });
  }

  async put(name: string, file: string) {
    const { size } = await stat(file);
    await this.client.send(
      new PutObjectCommand({ Bucket: this.bucket, Key: name, Body: createReadStream(file), ContentLength: size }),
    );
  }
  async get(name: string, target: string) {
    const { Body } = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: name }));
    await pipeline(Body as Readable, createWriteStream(target));
  }
  async list() {
    const names: string[] = [];
    let token: string | undefined;
    do {
      const page = await this.client.send(new ListObjectsV2Command({ Bucket: this.bucket, ContinuationToken: token }));
      names.push(...(page.Contents ?? []).map((o) => o.Key!).filter((n) => NAME.test(n)));
      token = page.NextContinuationToken;
    } while (token);
    return names;
  }
  async delete(name: string) {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: name }));
  }
}

/** Writes a pg_dump custom-format file. The password goes in the environment, not in the command line. */
export function pgDump(databaseUrl: string, pgDumpPath = 'pg_dump') {
  return (file: string) =>
    new Promise<void>((resolve, reject) => {
      const url = new URL(databaseUrl);
      const env = {
        ...process.env,
        PGHOST: url.hostname,
        PGPORT: url.port || '5432',
        PGUSER: decodeURIComponent(url.username),
        PGPASSWORD: decodeURIComponent(url.password),
        PGDATABASE: url.pathname.slice(1),
        ...(url.searchParams.get('sslmode') ? { PGSSLMODE: url.searchParams.get('sslmode')! } : {}),
      };
      const child = spawn(pgDumpPath, ['--format=custom', '--no-owner', '--no-privileges', '--file', file], { env });
      let errors = '';
      child.stderr.on('data', (d) => (errors += d));
      child.on('error', (error) => reject(new Error(`Could not run ${pgDumpPath}: ${error.message}`)));
      child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`pg_dump failed (${code}): ${errors.slice(-500)}`))));
    });
}

export interface BackupOptions {
  dump: (file: string) => Promise<void>;
  store: BackupStore;
  key: Buffer;
  /** How many backups to keep. The oldest are deleted after a new one is safely stored. */
  keep?: number;
  now?: Date;
}

/** Dumps the database, encrypts the dump and stores it. Nothing is deleted unless the upload worked. */
export async function runBackup({ dump, store, key, keep = 35, now = new Date() }: BackupOptions) {
  const folder = await mkdtemp(join(tmpdir(), 'avp-backup-'));
  try {
    const plain = join(folder, 'db.dump');
    const sealed = join(folder, 'db.dump.enc');
    await dump(plain);
    if ((await stat(plain)).size === 0) throw new Error('The database dump is empty');
    await encryptFile(plain, sealed, key);
    await rm(plain); // the unencrypted copy never leaves this folder
    const name = backupName(now);
    await store.put(name, sealed);

    const all = (await store.list()).sort().reverse();
    const stale = all.filter((n) => n !== name).slice(Math.max(keep - 1, 0));
    for (const old of stale) await store.delete(old);
    return { name, bytes: (await stat(sealed)).size, pruned: stale.length };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
