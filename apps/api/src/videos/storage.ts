import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';

const LINK_SECONDS = 3600;

export interface Storage {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  /** Removes a file. A file that is already gone is not an error. */
  delete(key: string): Promise<void>;
  /** Time-limited link. Local links are relative to the API; R2 links are absolute. */
  url(key: string, downloadName?: string): Promise<string>;
}

export class LocalStorage implements Storage {
  constructor(
    private readonly root: string,
    private readonly secret: string,
  ) {}

  path(key: string): string {
    const full = resolve(this.root, key);
    if (!full.startsWith(resolve(this.root) + sep)) throw new Error('Invalid storage key');
    return full;
  }

  async put(key: string, body: Buffer) {
    await mkdir(dirname(this.path(key)), { recursive: true });
    await writeFile(this.path(key), body);
  }

  async delete(key: string) {
    await rm(this.path(key), { force: true });
  }

  async url(key: string, downloadName?: string) {
    const expires = Math.floor(Date.now() / 1000) + LINK_SECONDS;
    const query = new URLSearchParams({ expires: String(expires), signature: this.sign(key, expires) });
    if (downloadName) query.set('download', downloadName);
    return `/files/${key}?${query}`;
  }

  verify(key: string, expires: number, signature: string): boolean {
    if (!Number.isInteger(expires) || expires < Date.now() / 1000) return false;
    const expected = Buffer.from(this.sign(key, expires));
    const given = Buffer.from(signature);
    return expected.length === given.length && timingSafeEqual(expected, given);
  }

  private sign(key: string, expires: number) {
    return createHmac('sha256', this.secret).update(`file:${key}:${expires}`).digest('base64url');
  }
}

export class R2Storage implements Storage {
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

  async put(key: string, body: Buffer, contentType: string) {
    await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: contentType }));
  }

  async delete(key: string) {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  url(key: string, downloadName?: string) {
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ResponseContentDisposition: downloadName ? `attachment; filename="${downloadName}"` : undefined,
    });
    return getSignedUrl(this.client, command, { expiresIn: LINK_SECONDS });
  }
}
