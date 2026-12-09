import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { createDb } from '../src/db.js';
import { SoftwareKey } from './software-key.js';

if (!/@(127\.0\.0\.1|localhost):/.test(process.env.DATABASE_URL ?? '')) {
  throw new Error('Tests only run against a local database');
}
process.env.AUTH_RATE_LIMIT = '1000';

const db = createDb();
let app: Awaited<ReturnType<typeof createApp>>;
let base: string;
const password = 'correct-horse-battery';
const origin = 'http://localhost:3001';

beforeAll(async () => {
  app = await createApp();
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
});
afterAll(async () => {
  await app.close();
  await db.$disconnect();
});
beforeEach(() => db.$executeRawUnsafe('TRUNCATE "User", "AuditLog", "WebAuthnChallenge" CASCADE'));

async function call(method: string, path: string, body?: object, headers: Record<string, string> = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body && JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

/** An admin who has signed in with a password only. */
async function freshAdmin() {
  const email = `${randomUUID()}@example.com`;
  await call('POST', '/auth/register', { email, name: 'Admin', password });
  await db.user.update({ where: { email }, data: { role: 'ADMIN' } });
  const login = (await call('POST', '/auth/login', { email, password })).body;
  return { email, token: login.accessToken as string };
}

async function addKey(token: string, key: SoftwareKey, name = 'Office key') {
  const start = await call('POST', '/auth/webauthn/register/options', {}, bearer(token));
  expect(start.status).toBe(200);
  const response = key.register(start.body.options, origin);
  return call('POST', '/auth/webauthn/register/verify', { challengeId: start.body.challengeId, response, name }, bearer(token));
}

async function signInWithKey(email: string, key: SoftwareKey, signedFor = origin) {
  const start = await call('POST', '/auth/webauthn/login/options', { email, password });
  expect(start.status).toBe(200);
  const response = key.sign(start.body.options, signedFor);
  return call('POST', '/auth/webauthn/login/verify', { challengeId: start.body.challengeId, response });
}

describe('security keys for admins', () => {
  it('a first key finishes sign-in setup, and then works as the second factor', async () => {
    const { email, token } = await freshAdmin();
    expect((await call('GET', '/admin/stats', undefined, bearer(token))).status).toBe(403);

    const key = new SoftwareKey();
    const added = await addKey(token, key);
    expect(added.status).toBe(200);
    expect((await call('GET', '/admin/stats', undefined, bearer(added.body.accessToken))).status).toBe(200);

    // The old password-only session no longer counts.
    const again = await call('POST', '/auth/login', { email, password });
    expect(again.status).toBe(401);
    expect(again.body).toMatchObject({ code: 'MFA_REQUIRED', methods: ['webauthn'] });

    const signedIn = await signInWithKey(email, key);
    expect(signedIn.status).toBe(200);
    expect((await call('GET', '/admin/stats', undefined, bearer(signedIn.body.accessToken))).status).toBe(200);
    const stored = await db.webAuthnCredential.findFirstOrThrow();
    expect(stored).toMatchObject({ counter: 1, name: 'Office key' });
    expect(stored.lastUsedAt).not.toBeNull();
  });

  it('refuses a wrong password before offering a challenge, and counts the failure', async () => {
    const { email, token } = await freshAdmin();
    await addKey(token, new SoftwareKey());
    const wrong = await call('POST', '/auth/webauthn/login/options', { email, password: 'not-the-password' });
    expect(wrong.status).toBe(401);
    expect((await db.user.findUniqueOrThrow({ where: { email } })).failedLogins).toBe(1);
  });

  it('refuses another key, a different site, a replay and an old signature', async () => {
    const { email, token } = await freshAdmin();
    const key = new SoftwareKey();
    await addKey(token, key);

    expect((await signInWithKey(email, new SoftwareKey())).status).toBe(401); // a key that was never registered
    expect((await signInWithKey(email, key, 'https://evil.example')).status).toBe(401); // signed for another site

    const start = await call('POST', '/auth/webauthn/login/options', { email, password });
    const response = key.sign(start.body.options, origin);
    const body = { challengeId: start.body.challengeId, response };
    expect((await call('POST', '/auth/webauthn/login/verify', body)).status).toBe(200);
    expect((await call('POST', '/auth/webauthn/login/verify', body)).status).toBe(401); // the same answer again

    const second = await call('POST', '/auth/webauthn/login/options', { email, password });
    const stale = new SoftwareKey();
    stale.counter = 0;
    Object.assign(stale, { credentialId: key.credentialId, privateKey: (key as unknown as { privateKey: unknown }).privateKey });
    const replayed = stale.sign(second.body.options, origin); // counter 1 again, which the server has already seen
    expect((await call('POST', '/auth/webauthn/login/verify', { challengeId: second.body.challengeId, response: replayed })).status).toBe(401);
  });

  it('refuses an expired challenge', async () => {
    const { email, token } = await freshAdmin();
    const key = new SoftwareKey();
    await addKey(token, key);
    const start = await call('POST', '/auth/webauthn/login/options', { email, password });
    await db.webAuthnChallenge.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    const result = await call('POST', '/auth/webauthn/login/verify', { challengeId: start.body.challengeId, response: key.sign(start.body.options, origin) });
    expect(result.status).toBe(401);
  });

  it('is for admins only, and a password-only session cannot add a key once 2FA exists', async () => {
    await call('POST', '/auth/register', { email: 'cust@example.com', name: 'Customer', password });
    const customer = (await call('POST', '/auth/login', { email: 'cust@example.com', password })).body;
    expect((await call('POST', '/auth/webauthn/register/options', {}, bearer(customer.accessToken))).status).toBe(403);

    const { email, token } = await freshAdmin();
    await addKey(token, new SoftwareKey());
    const passwordOnly = (await call('POST', '/auth/login', { email, password })).body;
    expect(passwordOnly.code).toBe('MFA_REQUIRED'); // no session at all without the key
    // An old password-only token, from before the key was added, is not enough either.
    expect((await call('POST', '/auth/webauthn/register/options', {}, bearer(token))).status).toBe(403);
  });

  it('works next to an authenticator app, and the last second factor cannot be removed', async () => {
    const { email, token } = await freshAdmin();
    const { secret } = (await call('POST', '/auth/2fa/setup', {}, bearer(token))).body;
    const confirmed = await call('POST', '/auth/2fa/confirm', { code: totpAt(secret, currentStep()) }, bearer(token));
    const asAdmin = bearer(confirmed.body.accessToken);

    const key = new SoftwareKey();
    expect((await addKey(confirmed.body.accessToken, key)).body).toEqual({ ok: true });
    const login = await call('POST', '/auth/login', { email, password });
    expect(login.body.methods).toEqual(['totp', 'webauthn']);

    const security = (await call('GET', '/admin/security', undefined, asAdmin)).body;
    expect(security).toMatchObject({ authenticatorApp: true, keys: [{ name: 'Office key' }] });
    const removed = await call('DELETE', `/admin/security/keys/${security.keys[0].id}`, undefined, asAdmin);
    expect(removed.body.keys).toEqual([]); // fine: the authenticator app remains

    await db.user.update({ where: { email }, data: { totpEnabledAt: null, totpSecretEnc: null } });
    const only = new SoftwareKey();
    expect((await addKey(confirmed.body.accessToken, only)).status).toBe(200);
    const [mine] = (await call('GET', '/admin/security', undefined, asAdmin)).body.keys;
    const refused = await call('DELETE', `/admin/security/keys/${mine.id}`, undefined, asAdmin);
    expect(refused.status).toBe(409);
  });

  it('limits how many keys one admin can register', async () => {
    const { token } = await freshAdmin();
    const first = await addKey(token, new SoftwareKey(), 'one');
    for (let i = 2; i <= 5; i++) expect((await addKey(first.body.accessToken, new SoftwareKey(), `key ${i}`)).status).toBe(200);
    const start = await call('POST', '/auth/webauthn/register/options', {}, bearer(first.body.accessToken));
    expect(start.status).toBe(409);
  });
});
