import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hash } from 'argon2';
import { createApp } from '../src/app.js';
import { referralCode } from '../src/auth/crypto.js';
import { config } from '../src/config.js';
import { createDb } from '../src/db.js';

if (!/@(127\.0\.0\.1|localhost):/.test(process.env.DATABASE_URL ?? '')) {
  throw new Error('Tests only run against a local database');
}

const db = createDb();
let app: Awaited<ReturnType<typeof createApp>>;
let base: string;
const email = 'boss@example.com';
const password = 'a-long-admin-password';

beforeAll(async () => {
  app = await createApp({ queue: { enqueue: async () => {} } });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
});
afterAll(async () => {
  process.env.ADMIN_2FA = 'on';
  await app.close();
  await db.$disconnect();
});
beforeEach(async () => {
  process.env.ADMIN_2FA = 'on';
  await db.$executeRawUnsafe('TRUNCATE "User", "AuditLog" CASCADE');
  await db.user.create({
    data: { email, role: 'ADMIN', passwordHash: await hash(password), referralCode: referralCode(), totpEnabledAt: new Date(), totpSecretEnc: 'unused' },
  });
});

const login = async () => {
  const response = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
  return { status: response.status, body: await response.json() };
};
const stats = async (token: string) => (await fetch(`${base}/admin/stats`, { headers: { authorization: `Bearer ${token}` } })).status;

describe('the admin 2FA switch', () => {
  it('is on unless set otherwise', async () => {
    expect((await login()).body.code).toBe('MFA_REQUIRED');
  });

  it('off lets an admin in with the password, and on again shuts that session out', async () => {
    process.env.ADMIN_2FA = 'off';
    const { status, body } = await login();
    expect(status).toBe(200);
    expect(body.totpSetupRequired).toBe(false);
    expect(await stats(body.accessToken)).toBe(200);

    process.env.ADMIN_2FA = 'on';
    expect(await stats(body.accessToken)).toBe(403);
  });

  it('cannot be off in production', () => {
    const before = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    process.env.ADMIN_2FA = 'off';
    try {
      Object.assign(process.env, { STORAGE: 'r2', QUEUE: 'cloud-tasks', PAYMENTS: 'cashfree-sandbox', PAYOUTS: 'off', EMAIL: 'off', PUSH: 'off' });
      expect(() => config()).toThrow('Production requires admin 2FA');
    } finally {
      process.env.NODE_ENV = before;
    }
  });
});
