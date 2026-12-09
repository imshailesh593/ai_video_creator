import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { invoiceExport, istMonth, monthlyAccounts, recurringRevenue } from '../src/admin/accounting.js';
import { systemHealth } from '../src/admin/health.js';
import { createApp } from '../src/app.js';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { subscribe } from '../src/billing/billing.js';
import { FakeGateway } from '../src/billing/gateway.js';
import { createDb } from '../src/db.js';
import { PayoutError } from '../src/payouts/errors.js';
import { requestPayout } from '../src/payouts/payouts.js';
import type { AiClient } from '../src/videos/ai-client.js';

if (!/@(127\.0\.0\.1|localhost):/.test(process.env.DATABASE_URL ?? '')) {
  throw new Error('Tests only run against a local database');
}
process.env.AUTH_RATE_LIMIT = '1000';

const db = createDb();
const ai = {
  health: async () => ({ provider: 'gemini' }),
} as unknown as AiClient;
let app: Awaited<ReturnType<typeof createApp>>;
let base: string;
const password = 'correct-horse-battery';

beforeAll(async () => {
  app = await createApp({ ai, gateway: new FakeGateway(), queue: { enqueue: async () => {} } });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
});
afterAll(async () => {
  await app.close();
  await db.$disconnect();
});
beforeEach(() =>
  db.$executeRawUnsafe(
    'TRUNCATE "User", "AuditLog", "FeatureFlag", "SiteSettings", "TaskRun", "BackupRun", "PipelineConfig", "Plan", "InvoiceSettings", "ReferralConfig" CASCADE',
  ),
);

async function call(method: string, path: string, body?: object, headers: Record<string, string> = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body && JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function admin() {
  const email = `${randomUUID()}@example.com`;
  await call('POST', '/auth/register', { email, name: 'Admin', password });
  await db.user.update({ where: { email }, data: { role: 'ADMIN' } });
  const login = (await call('POST', '/auth/login', { email, password })).body;
  const authorization = { authorization: `Bearer ${login.accessToken}` };
  const { secret } = (await call('POST', '/auth/2fa/setup', {}, authorization)).body;
  const confirmed = await call('POST', '/auth/2fa/confirm', { code: totpAt(secret, currentStep()) }, authorization);
  return { authorization: `Bearer ${confirmed.body.accessToken}` };
}

describe('feature flags', () => {
  it('are for admins only, and list every switch', async () => {
    const asAdmin = await admin();
    expect((await call('GET', '/admin/flags')).status).toBe(401);
    const flags = (await call('GET', '/admin/flags', undefined, asAdmin)).body;
    expect(flags.map((f: { key: string }) => f.key).sort()).toEqual(['checkout', 'referralPayouts', 'signups']);
    expect(flags.every((f: { enabled: boolean }) => f.enabled)).toBe(true);
    expect((await call('PUT', '/admin/flags/nonsense', { enabled: false }, asAdmin)).status).toBe(400);
  });

  it('closing sign-ups stops new accounts, and opening them again lets accounts in', async () => {
    const asAdmin = await admin();
    expect((await call('PUT', '/admin/flags/signups', { enabled: false }, asAdmin)).status).toBe(200);
    const refused = await call('POST', '/auth/register', { email: 'new@example.com', name: 'New', password });
    expect(refused.status).toBe(403);
    expect(refused.body.message).toContain('paused');
    expect((await call('GET', '/site')).body.signupsOpen).toBe(false);

    await call('PUT', '/admin/flags/signups', { enabled: true }, asAdmin);
    expect((await call('POST', '/auth/register', { email: 'new@example.com', name: 'New', password })).status).toBe(201);
    expect((await db.auditLog.findMany({ where: { action: 'featureFlag.set' } })).length).toBe(2);
  });

  it('closing checkout and payouts refuses those actions', async () => {
    const asAdmin = await admin();
    await call('PUT', '/admin/flags/checkout', { enabled: false }, asAdmin);
    await call('PUT', '/admin/flags/referralPayouts', { enabled: false }, asAdmin);
    const user = await db.user.create({ data: { referralCode: randomUUID(), email: 'c@example.com' } });
    await expect(subscribe(db, new FakeGateway(), user.id, randomUUID(), 'http://localhost:3000')).rejects.toThrow('paused');
    await expect(requestPayout(db, user.id)).rejects.toThrow(PayoutError);
    await expect(requestPayout(db, user.id)).rejects.toThrow('paused');
  });
});

describe('site settings', () => {
  it('are public once saved, and validated', async () => {
    const asAdmin = await admin();
    expect((await call('GET', '/site')).body).toMatchObject({ siteName: 'AI Video', announcement: '' });
    const saved = { siteName: 'Maveric Videos', supportEmail: 'help@example.com', supportPhone: '98765 43210', announcement: 'Diwali offer: 20% extra credits' };
    expect((await call('PUT', '/admin/site', saved, asAdmin)).status).toBe(200);
    expect((await call('GET', '/site')).body).toMatchObject(saved);
    expect((await call('PUT', '/admin/site', { ...saved, supportEmail: 'not-an-email' }, asAdmin)).status).toBe(400);
    expect((await call('PUT', '/admin/site', { ...saved, announcement: 'x'.repeat(301) }, asAdmin)).status).toBe(400);
  });
});

describe('system health', () => {
  const by = (report: Awaited<ReturnType<typeof systemHealth>>, name: string) => report.checks.find((c) => c.name === name)!;

  it('reports each part on its own, and a part that has never run is only a warning in development', async () => {
    const report = await systemHealth(db, ai);
    expect(by(report, 'Database').level).toBe('ok');
    expect(by(report, 'AI service')).toMatchObject({ level: 'ok', detail: 'Answering (gemini)' });
    expect(by(report, 'Scheduled jobs')).toMatchObject({ level: 'warn' });
    expect(by(report, 'Database backup')).toMatchObject({ level: 'warn', detail: 'No backup has been recorded' });
    expect(report.level).toBe('warn');
  });

  it('shows a failing AI service without hiding the other checks', async () => {
    const down = { health: async () => { throw new Error('AI service unreachable: connection refused'); } } as unknown as AiClient;
    const report = await systemHealth(db, down);
    expect(by(report, 'AI service')).toMatchObject({ level: 'fail', detail: expect.stringContaining('unreachable') });
    expect(by(report, 'Database').level).toBe('ok');
    expect(report.level).toBe('fail');
  });

  it('notices late jobs, failing jobs, old backups and emails that could not be sent', async () => {
    const now = new Date();
    const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000);
    const ok = { lastOkAt: now, lastError: null };
    for (const name of ['email-sync', 'payout-sync', 'billing-sync', 'sweep', 'cleanup']) {
      await db.taskRun.create({ data: { name, lastRunAt: now, ...ok } });
    }
    await db.backupRun.create({ data: { name: 'avp-x.dump.enc', bytes: 5_000_000, createdAt: minutesAgo(60) } });
    let report = await systemHealth(db, ai, now);
    expect(by(report, 'Scheduled jobs').level).toBe('ok');
    expect(by(report, 'Database backup')).toMatchObject({ level: 'ok' });
    expect(report.level).toBe('ok');

    await db.taskRun.update({ where: { name: 'email-sync' }, data: { lastRunAt: minutesAgo(30) } });
    await db.taskRun.update({ where: { name: 'payout-sync' }, data: { lastError: 'Cashfree timed out' } });
    await db.backupRun.updateMany({ data: { createdAt: minutesAgo(30 * 60) } });
    const user = await db.user.create({ data: { referralCode: randomUUID(), email: 'e@example.com' } });
    await db.email.create({ data: { userId: user.id, dedupeKey: 'k', subject: 's', body: 'b', attempts: 5 } });
    report = await systemHealth(db, ai, now);
    expect(by(report, 'Scheduled jobs')).toMatchObject({ level: 'fail', detail: expect.stringContaining('email-sync') });
    expect(by(report, 'Scheduled jobs').detail).toContain('Cashfree timed out');
    expect(by(report, 'Database backup').level).toBe('fail');
    expect(by(report, 'Email')).toMatchObject({ level: 'fail', detail: expect.stringContaining('5 tries') });
  });

  it('records a heartbeat when a scheduled endpoint is called', async () => {
    const secret = { 'x-task-secret': process.env.TASK_SECRET! };
    expect((await call('POST', '/internal/tasks/email-sync', {}, secret)).status).toBe(200);
    expect((await call('POST', '/internal/tasks/cleanup', {}, secret)).status).toBe(200);
    const runs = await db.taskRun.findMany({ orderBy: { name: 'asc' } });
    expect(runs.map((r) => r.name)).toEqual(['cleanup', 'email-sync']);
    expect(runs.every((r) => r.lastOkAt && r.lastError === null)).toBe(true);
  });

  it('is served to admins over HTTP', async () => {
    const asAdmin = await admin();
    const { body } = await call('GET', '/admin/health', undefined, asAdmin);
    expect(body.checks.map((c: { name: string }) => c.name)).toContain('Database backup');
  });
});

describe('accounting', () => {
  async function invoice(kind: 'INVOICE' | 'CREDIT_NOTE', number: string, issuedAt: string, grossPaise: number, buyer = 'Buyer') {
    const user = await db.user.create({ data: { referralCode: randomUUID(), email: `${randomUUID()}@example.com` } });
    const payment = await db.payment.create({
      data: { userId: user.id, status: 'PAID', amountPaise: grossPaise, taxPaise: 0, cashfreePaymentId: randomUUID(), paidAt: new Date(issuedAt) },
    });
    const taxable = Math.round((grossPaise * 10_000) / 11_800);
    const tax = grossPaise - taxable;
    const data = {
      seller: { legalName: 'S', address: 'A', gstin: '', stateCode: '27' },
      buyer: { name: buyer, email: 'b@example.com', stateCode: '27', gstin: '' },
      description: 'Starter - monthly subscription', sac: '998314', rateBps: 1800, grossPaise,
      tax: { taxablePaise: taxable, cgstPaise: tax / 2, sgstPaise: tax / 2, igstPaise: 0, taxPaise: tax },
    };
    const refund = kind === 'CREDIT_NOTE'
      ? await db.refund.create({ data: { paymentId: payment.id, amountPaise: grossPaise, cashfreeRefundId: randomUUID() } })
      : null;
    await db.invoice.create({ data: { kind, number, paymentId: payment.id, refundId: refund?.id, data, issuedAt: new Date(issuedAt) } });
  }

  it('works out MRR without GST, per plan', async () => {
    const plan = await db.plan.create({ data: { code: 'p', name: 'Starter', pricePaise: 118_000, gstRateBps: 1800, monthlyCredits: 100, dailyVideoLimit: 1 } });
    const user = await db.user.create({ data: { referralCode: randomUUID(), email: 'a@example.com' } });
    const other = await db.user.create({ data: { referralCode: randomUUID(), email: 'b@example.com' } });
    const gone = await db.user.create({ data: { referralCode: randomUUID(), email: 'c@example.com' } });
    for (const [u, status] of [[user, 'ACTIVE'], [other, 'ACTIVE'], [gone, 'CANCELLED']] as const) {
      await db.subscription.create({ data: { userId: u.id, planId: plan.id, status, pricePaise: 118_000, gstRateBps: 1800, monthlyCredits: 100 } });
    }
    expect(await recurringRevenue(db)).toEqual({
      activeSubscribers: 2, mrrPaise: 200_000, arrPaise: 2_400_000, arpuPaise: 100_000,
      byPlan: [{ plan: 'Starter', subscribers: 2, mrrPaise: 200_000 }],
    });
  });

  it('totals each month in India time, with refunds taken off', async () => {
    const now = new Date('2026-12-15T10:00:00Z');
    await invoice('INVOICE', 'AV/26/000001', '2026-12-02T10:00:00Z', 118_000);
    await invoice('INVOICE', 'AV/26/000002', '2026-11-30T19:00:00Z', 118_000); // 1 Dec 00:30 in India
    await invoice('INVOICE', 'AV/26/000003', '2026-11-10T10:00:00Z', 59_000);
    await invoice('CREDIT_NOTE', 'AVC/26/000001', '2026-12-05T10:00:00Z', 59_000);
    const [december, november] = await monthlyAccounts(db, 3, now);
    expect(december).toMatchObject({ month: '2026-12', invoicedPaise: 236_000, creditNotesPaise: 59_000, netRevenuePaise: 150_000, taxPaise: 27_000 });
    expect(november).toMatchObject({ month: '2026-11', invoicedPaise: 59_000, netRevenuePaise: 50_000 });
    expect(istMonth(new Date('2026-11-30T19:00:00Z'))).toBe('2026-12');
  });

  it('exports a month as CSV with credit notes negative and spreadsheet formulas defused', async () => {
    await invoice('INVOICE', 'AV/26/000001', '2026-12-02T10:00:00Z', 118_000, '=HYPERLINK("http://evil","pay")');
    await invoice('CREDIT_NOTE', 'AVC/26/000001', '2026-12-05T10:00:00Z', 59_000, 'Asha, Pune');
    await invoice('INVOICE', 'AV/26/000009', '2027-01-02T10:00:00Z', 118_000);
    const csv = await invoiceExport(db, '2026-12');
    const lines = csv.trim().split('\r\n');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain(`"'=HYPERLINK(""http://evil"",""pay"")"`);
    expect(lines[1]!.endsWith(',1000.00,90.00,90.00,0.00,1180.00')).toBe(true);
    expect(lines[2]).toContain('"Asha, Pune"');
    expect(lines[2]!.endsWith(',-500.00,-45.00,-45.00,0.00,-590.00')).toBe(true);
    expect(csv).not.toContain('AV/26/000009');
  });

  it('is served to admins, and the export month is validated', async () => {
    const asAdmin = await admin();
    expect((await call('GET', '/admin/accounting', undefined, asAdmin)).body.months).toHaveLength(12);
    expect((await call('GET', '/admin/accounting/export?month=2026-12', undefined, asAdmin)).body.filename).toBe('invoices-2026-12.csv');
    expect((await call('GET', '/admin/accounting/export?month=2026-13', undefined, asAdmin)).status).toBe(400);
  });
});

