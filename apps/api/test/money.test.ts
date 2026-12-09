import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { applyCredits, InsufficientCredits } from '../src/credits/credits.js';
import { createDb } from '../src/db.js';
import { verifyCashfreeSignature } from '../src/payments/cashfree-signature.js';
import { approvePayout, requestPayout, transitionPayout } from '../src/payouts/payouts.js';
import { computeTds, taxYear } from '../src/payouts/tds.js';
import { earningsSummary, syncCommission } from '../src/referrals/commissions.js';

// This suite wipes tables, so it refuses to run anywhere but the local database.
if (!/@(127\.0\.0\.1|localhost):/.test(process.env.DATABASE_URL ?? '')) {
  throw new Error('Tests only run against a local database');
}

const db = createDb();
const NOW = new Date('2026-12-08T06:00:00Z');
const LATER = new Date('2027-01-15T06:00:00Z'); // past the hold period

beforeEach(async () => {
  await db.$executeRawUnsafe(
    'TRUNCATE "User", "ReferralConfig", "AuditLog", "WebhookEvent", "Plan", "InvoiceSettings", "InvoiceCounter" RESTART IDENTITY CASCADE',
  );
  await db.referralConfig.create({
    data: { enabled: true, commissionBps: 2000, holdDays: 14, minPayoutPaise: 10_000 },
  });
});
afterAll(() => db.$disconnect());

const makeUser = (data: object = {}) => db.user.create({ data: { referralCode: randomUUID(), emailVerifiedAt: new Date(), ...data } });

async function setup() {
  const referrer = await makeUser();
  await db.payoutProfile.create({
    data: {
      userId: referrer.id,
      legalName: 'Test Referrer',
      panEncrypted: 'x',
      panHash: randomUUID(),
      panLast4: '1234',
      cashfreeBeneficiaryId: randomUUID(),
      accountMasked: 'XXXX1234',
      verifiedAt: NOW,
    },
  });
  const referee = await makeUser({ referredById: referrer.id });
  const admin = await makeUser({ role: 'ADMIN', totpEnabledAt: NOW });
  return { referrer, referee, admin };
}

/** ₹1,180 including ₹180 GST, so 20% commission is ₹200. */
async function pay(userId: string, amountPaise = 118_000, taxPaise = 18_000) {
  const payment = await db.payment.create({
    data: { userId, amountPaise, taxPaise, status: 'PAID', paidAt: NOW, cashfreePaymentId: randomUUID() },
  });
  await syncCommission(db, payment.id);
  return payment;
}

async function refund(paymentId: string, amountPaise: number) {
  await db.refund.create({ data: { paymentId, amountPaise, cashfreeRefundId: randomUUID() } });
  await syncCommission(db, paymentId);
}

describe('credits', () => {
  it('applies a key once, even when retried concurrently', async () => {
    const user = await makeUser();
    const grant = { userId: user.id, delta: 100, reason: 'PLAN_GRANT', idempotencyKey: 'g1' } as const;
    const results = await Promise.all([applyCredits(db, grant), applyCredits(db, grant)]);
    expect(results.sort()).toEqual([false, true]);
    expect((await db.creditWallet.findUniqueOrThrow({ where: { userId: user.id } })).balance).toBe(100);
  });

  it('never goes below zero under concurrent spending', async () => {
    const user = await makeUser();
    await applyCredits(db, { userId: user.id, delta: 50, reason: 'PLAN_GRANT', idempotencyKey: 'g2' });
    const spend = (key: string) =>
      applyCredits(db, { userId: user.id, delta: -40, reason: 'RENDER_DEBIT', idempotencyKey: key });
    const results = await Promise.allSettled([spend('a'), spend('b')]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: expect.any(InsufficientCredits) });
  });
});

describe('referral commission', () => {
  it('pays one level, on the amount excluding GST, once per payment', async () => {
    const { referrer, referee } = await setup();
    const grandchild = await makeUser({ referredById: referee.id });
    const payment = await pay(grandchild.id);
    await Promise.all([syncCommission(db, payment.id), syncCommission(db, payment.id)]);

    expect((await earningsSummary(db, referee.id, NOW)).onHoldPaise).toBe(20_000);
    expect((await earningsSummary(db, referrer.id, NOW)).onHoldPaise).toBe(0);
  });

  it('reverses partial refunds without drifting', async () => {
    const { referrer, referee } = await setup();
    const payment = await pay(referee.id);
    await refund(payment.id, 39_333);
    await refund(payment.id, 39_333);
    await refund(payment.id, 39_334);
    expect((await earningsSummary(db, referrer.id, LATER)).availablePaise).toBe(0);
  });

  it('stops after the configured number of payments', async () => {
    const { referrer, referee } = await setup();
    await db.referralConfig.update({ where: { id: 1 }, data: { maxPaymentsPerReferee: 1 } });
    await pay(referee.id);
    await pay(referee.id);
    expect((await earningsSummary(db, referrer.id, NOW)).onHoldPaise).toBe(20_000);
  });
});

describe('payouts', () => {
  it('blocks withdrawal during the hold period', async () => {
    const { referrer, referee } = await setup();
    await pay(referee.id);
    await expect(requestPayout(db, referrer.id, NOW)).rejects.toThrow('below the minimum');
  });

  it('cannot pay the same earnings twice', async () => {
    const { referrer, referee } = await setup();
    await pay(referee.id);
    const results = await Promise.allSettled([
      requestPayout(db, referrer.id, LATER),
      requestPayout(db, referrer.id, LATER),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  it('requires a 2FA admin', async () => {
    const { referrer, referee } = await setup();
    await pay(referee.id);
    const payout = await requestPayout(db, referrer.id, LATER);
    const weakAdmin = await makeUser({ role: 'ADMIN' });
    await expect(approvePayout(db, payout.id, weakAdmin.id, LATER)).rejects.toThrow('2FA');
    await expect(approvePayout(db, payout.id, referee.id, LATER)).rejects.toThrow('2FA');
  });

  it('deducts a refund that lands between request and approval', async () => {
    const { referrer, referee, admin } = await setup();
    await pay(referee.id);
    const second = await pay(referee.id);
    const payout = await requestPayout(db, referrer.id, LATER);
    await refund(second.id, 118_000);
    expect((await approvePayout(db, payout.id, admin.id, LATER)).grossPaise).toBe(20_000);
  });

  it('recovers an already-paid commission from later earnings', async () => {
    const { referrer, referee, admin } = await setup();
    const first = await pay(referee.id);
    const payout = await requestPayout(db, referrer.id, LATER);
    await approvePayout(db, payout.id, admin.id, LATER);
    await transitionPayout(db, payout.id, 'PROCESSING');
    await transitionPayout(db, payout.id, 'PAID');

    await refund(first.id, 118_000);
    expect((await earningsSummary(db, referrer.id, LATER)).availablePaise).toBe(-20_000);
    await pay(referee.id);
    expect((await earningsSummary(db, referrer.id, LATER)).availablePaise).toBe(0);
  });

  it('returns money to the balance when the transfer fails, and ignores webhook retries', async () => {
    const { referrer, referee, admin } = await setup();
    await pay(referee.id);
    const payout = await requestPayout(db, referrer.id, LATER);
    await approvePayout(db, payout.id, admin.id, LATER);
    await transitionPayout(db, payout.id, 'PROCESSING');
    await transitionPayout(db, payout.id, 'FAILED', { reason: 'bank rejected' });
    await transitionPayout(db, payout.id, 'FAILED');

    expect((await earningsSummary(db, referrer.id, LATER)).availablePaise).toBe(20_000);
    await expect(transitionPayout(db, payout.id, 'PAID')).rejects.toThrow('Cannot move');
  });

  it('deducts TDS on the whole year once the threshold is crossed', async () => {
    const { referrer, referee, admin } = await setup();
    const payOut = async () => {
      const payout = await requestPayout(db, referrer.id, LATER);
      const approved = await approvePayout(db, payout.id, admin.id, LATER);
      await transitionPayout(db, payout.id, 'PROCESSING');
      await transitionPayout(db, payout.id, 'PAID');
      return approved;
    };
    // ₹15,000 commission, then ₹10,000.
    await pay(referee.id, 7_500_000, 0);
    expect((await payOut()).tdsPaise).toBe(0);
    await pay(referee.id, 5_000_000, 0);
    const second = await payOut();
    expect(second.tdsPaise).toBe(50_000); // 2% of ₹25,000
    expect(second.netPaise).toBe(950_000);
  });
});

describe('tax helpers', () => {
  it('starts the tax year at midnight IST on 1 April', () => {
    expect(taxYear(new Date('2027-03-31T18:29:59Z'))).toBe('2026-27');
    expect(taxYear(new Date('2027-03-31T18:30:00Z'))).toBe('2027-28');
  });

  it('deducts nothing at exactly the threshold', () => {
    expect(
      computeTds({ grossPaise: 2_000_000, priorGrossPaise: 0, priorTdsPaise: 0, rateBps: 200, thresholdPaise: 2_000_000 }),
    ).toBe(0);
  });
});

describe('cashfree webhook signature', () => {
  it('accepts a genuine signature and rejects a tampered body', () => {
    const signature = createHmac('sha256', 'secret').update('123{"a":1}').digest('base64');
    expect(verifyCashfreeSignature('{"a":1}', '123', signature, 'secret')).toBe(true);
    expect(verifyCashfreeSignature('{"a":2}', '123', signature, 'secret')).toBe(false);
  });
});
