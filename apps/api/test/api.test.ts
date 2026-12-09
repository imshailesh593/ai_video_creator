import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { base32Encode, currentStep, totpAt } from '../src/auth/totp.js';
import { createDb } from '../src/db.js';
import { syncCommission } from '../src/referrals/commissions.js';

if (!/@(127\.0\.0\.1|localhost):/.test(process.env.DATABASE_URL ?? '')) {
  throw new Error('Tests only run against a local database');
}
process.env.AUTH_RATE_LIMIT = '1000';

const db = createDb();
let app: Awaited<ReturnType<typeof createApp>>;
let base: string;

beforeAll(async () => {
  await db.$executeRawUnsafe(
    'TRUNCATE "User", "ReferralConfig", "AuditLog", "WebhookEvent", "Plan", "InvoiceSettings", "InvoiceCounter" RESTART IDENTITY CASCADE',
  );
  app = await createApp();
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
});
afterAll(async () => {
  await app.close();
  await db.$disconnect();
});

async function call(method: string, path: string, body?: object, headers: Record<string, string> = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body && JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null };
}
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const password = 'correct-horse-battery';
const register = (email: string, referralCode?: string) =>
  call('POST', '/auth/register', { email, name: 'Test User', password, referralCode });

describe('totp', () => {
  it('matches the RFC 6238 SHA-1 vector', () => {
    const secret = base32Encode(Buffer.from('12345678901234567890'));
    expect(totpAt(secret, currentStep(59_000))).toBe('287082');
  });
});

describe('sessions', () => {
  it('rotates refresh tokens and revokes the family on reuse', async () => {
    const first = (await register('rotate@example.com')).body;
    const second = await call('POST', '/auth/refresh', { refreshToken: first.refreshToken });
    expect(second.status).toBe(200);
    expect((await call('POST', '/auth/refresh', { refreshToken: first.refreshToken })).status).toBe(401);
    expect((await call('POST', '/auth/refresh', { refreshToken: second.body.refreshToken })).status).toBe(401);
  });

  it('keeps the browser refresh token out of the response body', async () => {
    await register('browser@example.com');
    const response = await call('POST', '/auth/login', { email: 'browser@example.com', password }, { 'x-client': 'web' });
    expect(response.body.refreshToken).toBeUndefined();
    expect(response.headers.get('set-cookie')).toMatch(/rt_web=.*HttpOnly.*SameSite=Strict/);
  });

  it('locks the account after repeated wrong passwords', async () => {
    await register('lock@example.com');
    for (let i = 0; i < 5; i++) await call('POST', '/auth/login', { email: 'lock@example.com', password: 'wrong' });
    expect((await call('POST', '/auth/login', { email: 'lock@example.com', password })).status).toBe(401);
  });
});

describe('referral payout, end to end', () => {
  it('goes from sign-up to paid through the HTTP API', async () => {
    const referrer = (await register('referrer@example.com')).body;
    const asReferrer = bearer(referrer.accessToken);
    const { code } = (await call('GET', '/referrals', undefined, asReferrer)).body;
    await register('friend@example.com', code.toLowerCase());

    // Admin: no access until 2FA is enrolled.
    await register('admin@example.com');
    await db.user.update({ where: { email: 'admin@example.com' }, data: { role: 'ADMIN' } });
    const login = (await call('POST', '/auth/login', { email: 'admin@example.com', password })).body;
    expect(login.totpSetupRequired).toBe(true);
    expect((await call('GET', '/admin/stats', undefined, bearer(login.accessToken))).status).toBe(403);
    const { secret } = (await call('POST', '/auth/2fa/setup', {}, bearer(login.accessToken))).body;
    const totp = totpAt(secret, currentStep());
    const confirmed = await call('POST', '/auth/2fa/confirm', { code: totp }, bearer(login.accessToken));
    const asAdmin = bearer(confirmed.body.accessToken);
    // The same code cannot be used again.
    expect((await call('POST', '/auth/login', { email: 'admin@example.com', password, totp })).status).toBe(401);
    expect((await call('GET', '/admin/stats', undefined, asReferrer)).status).toBe(403);

    const configured = await call('PUT', '/admin/referral-config', {
      enabled: true, commissionBps: 2000, maxPaymentsPerReferee: null, holdDays: 0,
      minPayoutPaise: 10_000, tdsRateBps: 200, tdsThresholdPaise: 2_000_000,
    }, asAdmin);
    expect(configured.status).toBe(200);

    const friend = await db.user.findUniqueOrThrow({ where: { email: 'friend@example.com' } });
    const payment = await db.payment.create({
      data: {
        userId: friend.id, amountPaise: 118_000, taxPaise: 18_000, status: 'PAID',
        paidAt: new Date(Date.now() - 1000), cashfreePaymentId: 'p1',
      },
    });
    await syncCommission(db, payment.id);

    expect((await call('POST', '/payouts', {}, asReferrer)).status).toBe(400); // email and payout details missing
    await db.user.update({ where: { email: 'referrer@example.com' }, data: { emailVerifiedAt: new Date() } });
    const profile = { legalName: 'A Referrer', pan: 'abcde1234f', upiId: 'referrer@upi' };
    expect((await call('PUT', '/referrals/payout-profile', profile, asReferrer)).status).toBe(200);
    const me = (await call('GET', '/me', undefined, asReferrer)).body;
    expect((await call('POST', `/admin/users/${me.id}/verify-payout-profile`, {}, asAdmin)).status).toBe(200);

    const requested = await call('POST', '/payouts', {}, asReferrer);
    expect(requested.body.grossPaise).toBe(20_000);
    const at = `/admin/payouts/${requested.body.id}`;
    // Approval sends the money (fake gateway), so the payout comes back paid.
    expect((await call('POST', `${at}/approve`, {}, asAdmin)).body.status).toBe('PAID');

    const after = (await call('GET', '/referrals', undefined, asReferrer)).body;
    expect(after.summary).toMatchObject({ availablePaise: 0, paidPaise: 20_000 });
    expect(JSON.stringify(after)).not.toContain('ABCDE1234F');
    expect((await call('GET', '/admin/audit', undefined, asAdmin)).body.total).toBeGreaterThanOrEqual(5);
  });
});
