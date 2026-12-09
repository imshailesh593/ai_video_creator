import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LocalBackupStore, backupName, pgDump, runBackup } from '../src/backup/backup.js';
import { decryptFile, encryptFile, parseBackupKey } from '../src/backup/crypto.js';

let folder: string;
const key = randomBytes(32);

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'avp-backup-test-'));
});
afterAll(() => rm(folder, { recursive: true, force: true }));

describe('encrypted files', () => {
  it('round-trips a large file and hides its contents', async () => {
    const plain = join(folder, 'plain.bin');
    const secret = Buffer.from('customer@example.com paid 99900');
    await writeFile(plain, Buffer.concat([randomBytes(3_000_000), secret, randomBytes(100_000)]));
    await encryptFile(plain, join(folder, 'a.enc'), key);

    expect((await readFile(join(folder, 'a.enc'))).includes(secret)).toBe(false);
    await decryptFile(join(folder, 'a.enc'), join(folder, 'a.out'), key);
    expect((await readFile(join(folder, 'a.out'))).equals(await readFile(plain))).toBe(true);
  });

  it('uses a new IV every time', async () => {
    const plain = join(folder, 'same.bin');
    await writeFile(plain, 'same content');
    await encryptFile(plain, join(folder, 'one.enc'), key);
    await encryptFile(plain, join(folder, 'two.enc'), key);
    expect((await readFile(join(folder, 'one.enc'))).equals(await readFile(join(folder, 'two.enc')))).toBe(false);
  });

  it('refuses a wrong key, a changed byte and a file that is not a backup, and leaves no output', async () => {
    const plain = join(folder, 'p.bin');
    await writeFile(plain, randomBytes(50_000));
    await encryptFile(plain, join(folder, 'p.enc'), key);

    await expect(decryptFile(join(folder, 'p.enc'), join(folder, 'wrong.out'), randomBytes(32))).rejects.toThrow('wrong key');
    const bytes = await readFile(join(folder, 'p.enc'));
    const middle = bytes.length >> 1;
    bytes[middle] = bytes[middle]! ^ 1;
    await writeFile(join(folder, 'bad.enc'), bytes);
    await expect(decryptFile(join(folder, 'bad.enc'), join(folder, 'bad.out'), key)).rejects.toThrow('damaged');
    await writeFile(join(folder, 'junk.enc'), randomBytes(100));
    await expect(decryptFile(join(folder, 'junk.enc'), join(folder, 'junk.out'), key)).rejects.toThrow('Not a backup');

    const left = await readdir(folder);
    expect(left.filter((n) => ['wrong.out', 'bad.out', 'junk.out'].includes(n) || n.endsWith('.part'))).toEqual([]);
  });

  it('wants a 32 byte key', () => {
    expect(() => parseBackupKey('c2hvcnQ=')).toThrow('32 bytes');
    expect(parseBackupKey(key.toString('base64'))).toEqual(key);
  });
});

describe('running a backup', () => {
  const dump = async (file: string) => writeFile(file, 'PGDMP-pretend-database');

  it('stores an encrypted dump that restores to the original', async () => {
    const store = new LocalBackupStore(join(folder, 'store1'));
    const result = await runBackup({ dump, store, key, now: new Date('2026-12-10T01:30:00Z') });
    expect(result.name).toBe('avp-20261210T013000Z.dump.enc');
    expect(await store.list()).toEqual([result.name]);

    await store.get(result.name, join(folder, 'fetched.enc'));
    await decryptFile(join(folder, 'fetched.enc'), join(folder, 'restored.dump'), key);
    expect(await readFile(join(folder, 'restored.dump'), 'utf8')).toBe('PGDMP-pretend-database');
    expect((await readFile(join(folder, 'fetched.enc'))).includes(Buffer.from('pretend'))).toBe(false);
  });

  it('keeps only the newest backups, and never deletes anything when the dump fails', async () => {
    const store = new LocalBackupStore(join(folder, 'store2'));
    for (const day of ['07', '08', '09', '10']) {
      await runBackup({ dump, store, key, keep: 3, now: new Date(`2026-12-${day}T02:00:00Z`) });
    }
    expect(await store.list()).toEqual([
      'avp-20261208T020000Z.dump.enc', 'avp-20261209T020000Z.dump.enc', 'avp-20261210T020000Z.dump.enc',
    ]);

    await expect(runBackup({ dump: async () => { throw new Error('connection refused'); }, store, key, keep: 3 })).rejects.toThrow('refused');
    await expect(runBackup({ dump: async (f) => writeFile(f, ''), store, key, keep: 3 })).rejects.toThrow('empty');
    expect(await store.list()).toHaveLength(3);
  });

  it('leaves no unencrypted copy behind', async () => {
    const before = (await readdir(tmpdir())).filter((n) => n.startsWith('avp-backup-')).length;
    await runBackup({ dump, store: new LocalBackupStore(join(folder, 'store3')), key });
    expect((await readdir(tmpdir())).filter((n) => n.startsWith('avp-backup-')).length).toBe(before);
  });

  it('names files so that sorting by name sorts by time', () => {
    expect(backupName(new Date('2026-01-02T03:04:05Z')) < backupName(new Date('2026-01-02T03:04:06Z'))).toBe(true);
  });

  it('reports a missing pg_dump clearly', async () => {
    await expect(pgDump('postgresql://u:p@127.0.0.1:5433/db', 'no-such-pg-dump')(join(folder, 'x.dump'))).rejects.toThrow(
      'Could not run no-such-pg-dump',
    );
    expect((await stat(folder)).isDirectory()).toBe(true);
  });
});
