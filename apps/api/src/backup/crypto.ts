import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { open, rename, rm, stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/**
 * File layout: "AVPBK1" | 12-byte random IV | AES-256-GCM ciphertext | 16-byte tag.
 * The tag is checked before a restored file is kept, so a damaged or tampered backup is refused.
 */
const MAGIC = Buffer.from('AVPBK1');
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEADER = MAGIC.length + IV_BYTES;

export function parseBackupKey(value: string): Buffer {
  const key = Buffer.from(value, 'base64');
  if (key.length !== 32) throw new Error('BACKUP_KEY must be 32 bytes, base64 (node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64\'))")');
  return key;
}

export async function encryptFile(source: string, target: string, key: Buffer) {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  async function* parts() {
    yield MAGIC;
    yield iv;
    for await (const chunk of createReadStream(source)) yield cipher.update(chunk as Buffer);
    yield cipher.final();
    yield cipher.getAuthTag();
  }
  await pipeline(Readable.from(parts()), createWriteStream(target));
}

export async function decryptFile(source: string, target: string, key: Buffer) {
  const size = (await stat(source)).size;
  if (size < HEADER + TAG_BYTES) throw new Error('Not a backup file');
  const file = await open(source, 'r');
  let header: Buffer, tag: Buffer;
  try {
    header = Buffer.alloc(HEADER);
    await file.read(header, 0, HEADER, 0);
    tag = Buffer.alloc(TAG_BYTES);
    await file.read(tag, 0, TAG_BYTES, size - TAG_BYTES);
  } finally {
    await file.close();
  }
  if (!header.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('Not a backup file');
  const decipher = createDecipheriv('aes-256-gcm', key, header.subarray(MAGIC.length));
  decipher.setAuthTag(tag);

  async function* parts() {
    for await (const chunk of createReadStream(source, { start: HEADER, end: size - TAG_BYTES - 1 })) {
      yield decipher.update(chunk as Buffer);
    }
    yield decipher.final(); // throws if the key is wrong or the file was changed
  }
  const partial = `${target}.part`;
  try {
    await pipeline(Readable.from(parts()), createWriteStream(partial));
  } catch (error) {
    await rm(partial, { force: true });
    throw new Error('Could not decrypt: wrong key, or the backup is damaged', { cause: error });
  }
  await rename(partial, target);
}
