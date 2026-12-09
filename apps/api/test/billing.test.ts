import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import {
  cancelSubscription, entitlement, reconcile, recordRefund, requestRefund, subscribe, syncSubscription,
} from '../src/billing/billing.js';
import { FakeGateway } from '../src/billing/gateway.js';
import { splitTax } from '../src/billing/invoices.js';
import { createDb } from '../src/db.js';
import { createRender } from '../src/videos/pipeline.js';

if (!/@(127\.0\.0\.1|localhost):/.test(process.env.DATABASE_URL ?? '')) {
  throw new Error('Tests only run against a local database');
}
process.env.AUTH_RATE_LIMIT = '1000';
process.env.CASHFREE_WEBHOOK_SECRET = 'test-webhook-secret';

const db = createDb();
const gateway = new FakeGateway();
let app: Awaited<ReturnType<typeof createApp>>;
let base: string;
let planId: string;

beforeAll(async () => {
  app = await createApp({ gateway, queue: { enqueue: async () => {} } });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
});
afterAll(async () => {
  await app.close();
  await db.$disconnect();
});
beforeEach(async () => {
  await db.$executeRawUnsafe(
    'TRUNCATE "User", "ReferralConfig", "AuditLog", "WebhookEvent", "Plan", "PipelineConfig", "InvoiceSettings", "InvoiceCounter" CASCADE',
  );
  await db.invoiceSettings.create({
    data: { id: 1, legalName: 'Test Seller', address: 'Pune', gstin: '27ABCDE1234F1Z5', stateCode: '27' },
  });
  const plan = await db.plan.create({
    data: {
      code: 'starter', name: 'Starter', pricePaise: 118_000, gstRateBps: 1800,
      monthlyCredits: 300, dailyVideoLimit: 1, maxResolution: '720p',
    },
  });
  planId = plan.id;
});

async function customer(referredById?: string) {
  const user = await db.user.create({
    data: { referralCode: randomUUID(), email: `${randomUUID()}@example.com`, referredById },
  });
  await db.billingProfile.create({
    data: { userId: user.id, name: 'Buyer', phone: '9876543210', stateCode: '27' },
  });
  return user;
}

/** Subscribes and approves the mandate, which collects the first month. */
async function paidCustomer(referredById?: string) {
  const user = await customer(referredById);
  const { id } = await subscribe(db, gateway, user.id, planId, 'http://web');
  gateway.charge(id);
  await syncSubscription(db, gateway, id);
  const payment = await db.payment.findFirstOrThrow({ where: { userId: user.id } });
  return { user, subscriptionId: id, payment };
}

const balance = async (userId: string) => (await db.creditWallet.findUniqueOrThrow({ where: { userId } })).balance;
const numbers = async () => (await db.invoice.findMany({ orderBy: { number: 'asc' } })).map((i) => i.number);
const commission = async (userId: string) =>
  (await db.commissionEntry.aggregate({ where: { beneficiaryId: userId }, _sum: { amountPaise: true } }))._sum.amountPaise;

describe('GST', () => {
  it('takes tax out of an inclusive price without losing a paisa', () => {
    expect(splitTax(118_000, 1800, true)).toMatchObject({ taxablePaise: 100_000, cgstPaise: 9000, sgstPaise: 9000, igstPaise: 0 });
    expect(splitTax(118_000, 1800, false)).toMatchObject({ taxablePaise: 100_000, igstPaise: 18_000, cgstPaise: 0 });
    for (const gross of [99_900, 100, 49_901]) {
      const tax = splitTax(gross, 1800, true);
      expect(tax.taxablePaise + tax.cgstPaise + tax.sgstPaise + tax.igstPaise).toBe(gross);
    }
  });
});

describe('payments', () => {
  it('records one payment, grant and invoice however often it hears about it', async () => {
    const { user, subscriptionId } = await paidCustomer();
    await Promise.all([1, 2, 3].map(() => syncSubscription(db, gateway, subscriptionId)));

    expect(await db.payment.count()).toBe(1);
    expect(await balance(user.id)).toBe(300);
    expect(await numbers()).toEqual([expect.stringMatching(/^AV\/\d\d-\d\d\/000001$/)]);
    expect((await entitlement(db, user.id))?.plan.code).toBe('starter');
  });

  it('numbers invoices without gaps across customers and renewals', async () => {
    const first = await paidCustomer();
    await paidCustomer();
    gateway.charge(first.subscriptionId);
    await syncSubscription(db, gateway, first.subscriptionId);

    expect((await numbers()).map((n) => n.slice(-6))).toEqual(['000001', '000002', '000003']);
    expect(await balance(first.user.id)).toBe(600);
  });

  it('gives nothing for a failed or token charge', async () => {
    const user = await customer();
    const { id } = await subscribe(db, gateway, user.id, planId, 'http://web');
    gateway.charge(id, 'FAILED');
    gateway.charge(id).amountPaise = 100;
    await syncSubscription(db, gateway, id);

    expect(await db.payment.count()).toBe(0);
    expect(await entitlement(db, user.id)).toBeNull();
  });

  it('allows only one plan at a time and reuses an open checkout', async () => {
    const user = await customer();
    const first = await subscribe(db, gateway, user.id, planId, 'http://web');
    expect(await subscribe(db, gateway, user.id, planId, 'http://web')).toEqual(first);
    gateway.charge(first.id);
    // Paid, but we have not been told yet: asking again must find out.
    await expect(subscribe(db, gateway, user.id, planId, 'http://web')).rejects.toThrow('Cancel your current plan');
    expect(await db.payment.count()).toBe(1);
  });

  it('keeps access to the end of the month after cancelling', async () => {
    const { user, subscriptionId } = await paidCustomer();
    const subscription = await db.subscription.findUniqueOrThrow({ where: { id: subscriptionId } });
    await cancelSubscription(db, gateway, subscription);

    expect(await gateway.subscriptionStatus(subscriptionId)).toBe('CANCELLED');
    expect(await entitlement(db, user.id)).not.toBeNull();
    expect(await entitlement(db, user.id, new Date(Date.now() + 40 * 86_400_000))).toBeNull();
  });

  it('leaves an unchanged subscription untouched, so old ones drop out of the sweep', async () => {
    const { subscriptionId } = await paidCustomer();
    const read = () => db.subscription.findUniqueOrThrow({ where: { id: subscriptionId } });
    const before = (await read()).updatedAt;
    await syncSubscription(db, gateway, subscriptionId);
    expect((await read()).updatedAt).toEqual(before);
  });

  it('finds a renewal whose webhook never arrived', async () => {
    const { user, subscriptionId } = await paidCustomer();
    gateway.charge(subscriptionId);
    expect((await reconcile(db, gateway)).failures).toBe(0);
    expect(await balance(user.id)).toBe(600);
  });
});

describe('refunds', () => {
  beforeEach(async () => {
    await db.referralConfig.create({ data: { id: 1, enabled: true, commissionBps: 2000, holdDays: 0, minPayoutPaise: 10_000 } });
  });

  it('takes back credits and commission in proportion, with a credit note', async () => {
    const referrer = await customer();
    const { user, payment } = await paidCustomer(referrer.id);
    expect(await commission(referrer.id)).toBe(20_000); // 20% of the price before tax

    await requestRefund(db, gateway, payment.id, 59_000);
    expect(await balance(user.id)).toBe(150);
    expect(await commission(referrer.id)).toBe(10_000);
    expect(await numbers()).toContainEqual(expect.stringMatching(/^AVC\/\d\d-\d\d\/000001$/));
    expect(await entitlement(db, user.id)).not.toBeNull();

    await expect(requestRefund(db, gateway, payment.id, 59_001)).rejects.toThrow('more than is left');
    await requestRefund(db, gateway, payment.id, 59_000);
    expect(await balance(user.id)).toBe(0);
    expect(await commission(referrer.id)).toBe(0);
    expect(await entitlement(db, user.id)).toBeNull(); // no renewal grace after a full refund
  });

  it('keeps the current month when an older one is refunded', async () => {
    const user = await customer();
    const { id } = await subscribe(db, gateway, user.id, planId, 'http://web');
    gateway.charge(id, 'SUCCESS', new Date(Date.now() - 31 * 86_400_000));
    gateway.charge(id);
    await syncSubscription(db, gateway, id);
    const oldest = await db.payment.findFirstOrThrow({ orderBy: { paidAt: 'asc' } });

    await requestRefund(db, gateway, oldest.id, oldest.amountPaise);
    expect(await entitlement(db, user.id)).not.toBeNull();
  });

  it('does not reverse anything for a pending or failed refund', async () => {
    const referrer = await customer();
    const { user, payment } = await paidCustomer(referrer.id);
    const refund = { paymentId: payment.id, refundId: 'rf_dashboard', amountPaise: 118_000 };

    await recordRefund(db, { ...refund, status: 'PENDING' });
    await recordRefund(db, { ...refund, status: 'FAILED' });
    expect(await commission(referrer.id)).toBe(20_000);
    expect(await balance(user.id)).toBe(300);
    expect(await db.invoice.count()).toBe(1);

    await recordRefund(db, { ...refund, status: 'SUCCESS' });
    await recordRefund(db, { ...refund, status: 'SUCCESS' });
    expect(await commission(referrer.id)).toBe(0);
    expect(await db.invoice.count()).toBe(2);
  });
});

describe('plan limits', () => {
  it('caps resolution and videos per day', async () => {
    const { user } = await paidCustomer();
    const project = await db.videoProject.create({ data: { userId: user.id, title: 't', brief: {}, targetSeconds: 30 } });
    const script = (version: number) =>
      db.script.create({
        data: {
          projectId: project.id,
          version,
          approvedAt: new Date(),
          scenes: { style: 's', scenes: [{ seconds: 15, visual: 'v', voiceover: '', overlayText: '' }] },
        },
      });
    const first = await script(1);

    await expect(createRender(db, user.id, first.id, '1080p')).rejects.toThrow('up to 720p');
    await createRender(db, user.id, first.id, '720p');
    await expect(createRender(db, user.id, (await script(2)).id, '720p')).rejects.toThrow('video limit');
  });
});

describe('old 360p plans', () => {
  it('still get 720p, the lowest quality we make now', async () => {
    const { user } = await paidCustomer();
    await db.plan.updateMany({ data: { maxResolution: '360p' } });
    const project = await db.videoProject.create({ data: { userId: user.id, title: 't', brief: {}, targetSeconds: 30 } });
    const script = await db.script.create({
      data: {
        projectId: project.id,
        version: 1,
        approvedAt: new Date(),
        scenes: { style: 's', scenes: [{ seconds: 15, visual: 'v', voiceover: '', overlayText: '' }] },
      },
    });
    await expect(createRender(db, user.id, script.id, '1080p')).rejects.toThrow('Your plan goes up to');
    await expect(createRender(db, user.id, script.id, '720p')).resolves.toMatchObject({ resolution: 'P720' });
  });
});

describe('over HTTP', () => {
  const call = async (method: string, path: string, body?: object, headers: Record<string, string> = {}) => {
    const response = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body && JSON.stringify(body),
    });
    const bytes = Buffer.from(await response.arrayBuffer());
    const isJson = response.headers.get('content-type')?.includes('json');
    return { status: response.status, bytes, body: isJson ? JSON.parse(bytes.toString()) : null };
  };
  const signIn = async (email: string) => {
    const { body } = await call('POST', '/auth/register', { email, name: 'Buyer', password: 'correct-horse-battery' });
    return { authorization: `Bearer ${body.accessToken}` };
  };
  const webhook = (event: object, secret = 'test-webhook-secret') => {
    const raw = JSON.stringify(event, null, 2); // spacing must survive: the signature covers raw bytes
    const timestamp = String(Date.now());
    return fetch(`${base}/webhooks/cashfree`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-webhook-timestamp': timestamp,
        'x-webhook-signature': createHmac('sha256', secret).update(timestamp + raw).digest('base64'),
      },
      body: raw,
    });
  };

  it('goes from billing details to a downloadable invoice only its owner can open', async () => {
    const buyer = await signIn('buyer@example.com');
    const [plan] = (await call('GET', '/plans')).body;
    expect((await call('POST', '/billing/subscribe', { planId: plan.id }, buyer)).status).toBe(400);

    const profile = { name: 'Buyer', phone: '9876543210', stateCode: '29', gstin: '27ABCDE1234F1Z5' };
    expect((await call('PUT', '/billing/profile', profile, buyer)).status).toBe(400); // state mismatch
    expect((await call('PUT', '/billing/profile', { ...profile, gstin: '' }, buyer)).status).toBe(200);
    expect((await call('POST', '/billing/subscribe', { planId: plan.id }, buyer)).body.mode).toBe('fake');
    expect((await call('POST', '/billing/dev/pay', {}, buyer)).status).toBe(200);

    const overview = (await call('GET', '/billing', undefined, buyer)).body;
    expect(overview.access.planName).toBe('Starter');
    const [invoice] = overview.invoices;
    const pdf = await call('GET', `/billing/invoices/${invoice.id}/pdf`, undefined, buyer);
    expect(pdf.bytes.subarray(0, 4).toString()).toBe('%PDF');
    const stored = await db.invoice.findUniqueOrThrow({ where: { id: invoice.id } });
    expect((stored.data as { tax: { igstPaise: number } }).tax.igstPaise).toBe(18_000); // another state

    const stranger = await signIn('stranger@example.com');
    expect((await call('GET', `/billing/invoices/${invoice.id}/pdf`, undefined, stranger)).status).toBe(404);

    expect((await call('POST', '/billing/cancel', {}, buyer)).status).toBe(200);
    expect((await call('GET', '/billing', undefined, buyer)).body.subscription).toBeNull();
  });

  it('acts on signed webhooks only, once', async () => {
    const user = await customer();
    const { id } = await subscribe(db, gateway, user.id, planId, 'http://web');
    gateway.charge(id);
    const event = { type: 'SUBSCRIPTION_PAYMENT_SUCCESS', data: { subscription_id: id } };

    expect((await webhook(event, 'wrong')).status).toBe(403);
    expect(await db.payment.count()).toBe(0);
    expect((await webhook(event)).status).toBe(200);
    expect((await webhook(event)).status).toBe(200);
    expect(await db.payment.count()).toBe(1);

    const payment = await db.payment.findFirstOrThrow();
    const refunded = await webhook({
      type: 'SUBSCRIPTION_REFUND_STATUS',
      data: { cf_payment_id: payment.cashfreePaymentId, refund_id: 'rf_x', refund_amount: 1180, refund_status: 'SUCCESS' },
    });
    expect(refunded.status).toBe(200);
    expect(await balance(user.id)).toBe(0);
  });

  it('runs the reconciliation task only with the task secret', async () => {
    expect((await call('POST', '/internal/tasks/billing-sync', {}, { 'x-task-secret': 'nope' })).status).toBe(403);
  });
});
