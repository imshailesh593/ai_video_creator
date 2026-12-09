import { constants, createHmac, generateKeyPairSync, privateDecrypt, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { createDb } from '../src/db.js';
import { CashfreePayoutGateway, FakePayoutGateway, type TransferState } from '../src/payouts/gateway.js';
import { approvePayout, requestPayout } from '../src/payouts/payouts.js';
import {
  abandonPayout, payoutIdFrom, reconcilePayouts, sendPayout, syncPayout, transferId,
} from '../src/payouts/transfers.js';
import { earningsSummary, syncCommission } from '../src/referrals/commissions.js';

if (!/@(127\.0\.0\.1|localhost):/.test(process.env.DATABASE_URL ?? '')) {
  throw new Error('Tests only run against a local database');
}
process.env.AUTH_RATE_LIMIT = '1000';
process.env.CASHFREE_PAYOUT_CLIENT_SECRET = 'payout-secret';

/** A bank that can be told to misbehave. */
class Bank extends FakePayoutGateway {
  sends = 0;
  answer: TransferState | null = null; // what a new transfer reports
  lose: 'before' | 'after' | null = null; // the request fails before or after reaching Cashfree

  override async transfer(input: { transferId: string; beneficiaryId: string; amountPaise: number }) {
    this.sends++;
    if (this.lose === 'before') throw new Error('timeout');
    let result = await super.transfer(input);
    if (this.answer && result.statusCode !== 'DUPLICATE_TRANSFER') {
      this.set(input.transferId, this.answer);
      result = { ...this.answer, amountPaise: input.amountPaise };
    }
    if (this.lose === 'after') throw new Error('timeout');
    return result;
  }

  set(id: string, state: TransferState) {
    this.transfers.set(id, { ...state, amountPaise: this.transfers.get(id)?.amountPaise ?? 0 });
  }
}

const pending = { status: 'PENDING', statusCode: 'SENT_TO_BANK' };
const completed = { status: 'SUCCESS', statusCode: 'COMPLETED', utr: 'UTR1' };
const reversed = { status: 'REVERSED', statusCode: 'RETURNED_FROM_BENEFICIARY' };

const db = createDb();
const bank = new Bank();
let app: Awaited<ReturnType<typeof createApp>>;
let base: string;

beforeAll(async () => {
  app = await createApp({ payoutGateway: bank, queue: { enqueue: async () => {} } });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
});
afterAll(async () => {
  await app.close();
  await db.$disconnect();
});
beforeEach(async () => {
  await db.$executeRawUnsafe('TRUNCATE "User", "ReferralConfig", "AuditLog", "WebhookEvent", "Plan" CASCADE');
  await db.referralConfig.create({ data: { id: 1, enabled: true, commissionBps: 2000, holdDays: 0, minPayoutPaise: 100 } });
  bank.sends = 0;
  bank.answer = null;
  bank.lose = null;
  bank.transfers.clear();
});

const makeUser = (data: object = {}) => db.user.create({ data: { referralCode: randomUUID(), emailVerifiedAt: new Date(), ...data } });

/** A referrer with ₹200 earned and an approved payout, ready to send. */
async function approved(upi = 'referrer@upi') {
  const referrer = await makeUser();
  const beneficiary = `b_${randomUUID().replaceAll('-', '')}`;
  await bank.addBeneficiary({ id: beneficiary, vpa: upi });
  await db.payoutProfile.create({
    data: {
      userId: referrer.id, legalName: 'A Referrer', panEncrypted: 'x', panHash: randomUUID(), panLast4: '1234',
      cashfreeBeneficiaryId: beneficiary, accountMasked: 're***@upi', verifiedAt: new Date(),
    },
  });
  const referee = await makeUser({ referredById: referrer.id });
  const payment = await db.payment.create({
    data: {
      userId: referee.id, amountPaise: 118_000, taxPaise: 18_000, status: 'PAID',
      paidAt: new Date(Date.now() - 1000), cashfreePaymentId: randomUUID(),
    },
  });
  await syncCommission(db, payment.id);
  const admin = await makeUser({ role: 'ADMIN', totpEnabledAt: new Date() });
  const requested = await requestPayout(db, referrer.id);
  const payout = await approvePayout(db, requested.id, admin.id);
  return { referrer, admin, payout, id: payout.id };
}

const read = (id: string) => db.payout.findUniqueOrThrow({ where: { id } });
const available = async (userId: string) => (await earningsSummary(db, userId)).availablePaise;
const age = (id: string) => db.payout.update({ where: { id }, data: { sentAt: new Date(Date.now() - 11 * 60_000) } });

describe('sending', () => {
  it('marks paid only when the bank has completed the transfer', async () => {
    const { id, admin } = await approved();
    bank.answer = { status: 'SUCCESS', statusCode: 'SENT_TO_BENEFICIARY' };
    expect((await sendPayout(db, bank, id, admin.id)).status).toBe('PROCESSING');
    expect(bank.transfers.get(transferId(id))).toBeDefined();

    bank.set(transferId(id), completed);
    await syncPayout(db, bank, id);
    expect(await read(id)).toMatchObject({ status: 'PAID', bankReference: 'UTR1' });
  });

  it('sends once when two admins click at the same moment', async () => {
    const { id, admin } = await approved();
    await Promise.allSettled([sendPayout(db, bank, id, admin.id), sendPayout(db, bank, id, admin.id)]);
    expect(bank.sends).toBe(1);
    expect((await read(id)).status).toBe('PAID');
  });

  it('returns the money to the balance when the bank declines', async () => {
    const { id, admin, referrer } = await approved('failure@upi');
    expect((await sendPayout(db, bank, id, admin.id)).status).toBe('FAILED');
    expect(await available(referrer.id)).toBe(20_000);
    expect((await read(id)).providerStatus).toBe('FAILED BENE_BANK_DECLINED');
  });

  it.each([
    ['INVALID_BENE_VPA', 'Check your UPI ID'],
    ['BENE_BANK_DECLINED', 'Your bank did not accept it'],
    ['INSUFFICIENT_BALANCE', 'request it again later'],
    ['A_CODE_WE_DO_NOT_KNOW', 'request it again later'],
  ])('tells the referrer what they can do about %s', async (statusCode, advice) => {
    const { id, admin } = await approved();
    bank.answer = { status: 'FAILED', statusCode };
    const { failureReason } = await sendPayout(db, bank, id, admin.id);
    expect(failureReason).toContain(advice);
    expect(failureReason!.includes('UPI')).toBe(advice.includes('UPI') || statusCode === 'BENE_BANK_DECLINED');
  });

  it('keeps the money reserved when the answer is lost, and does not pay twice', async () => {
    const { id, admin, referrer } = await approved();
    bank.lose = 'after';
    expect((await sendPayout(db, bank, id, admin.id)).status).toBe('PROCESSING');
    expect(await available(referrer.id)).toBe(0);

    bank.lose = null;
    expect((await sendPayout(db, bank, id, admin.id)).status).toBe('PAID'); // found, not resent
    expect(bank.sends).toBe(1);
  });

  it('waits before resending or cancelling a transfer Cashfree has not got', async () => {
    const { id, admin, referrer } = await approved();
    bank.lose = 'before';
    await sendPayout(db, bank, id, admin.id);
    await expect(sendPayout(db, bank, id, admin.id)).rejects.toThrow('ten minutes');
    await expect(abandonPayout(db, bank, id, admin.id)).rejects.toThrow('ten minutes');

    await age(id);
    await syncPayout(db, bank, id);
    expect((await read(id)).providerStatus).toBe('NOT_FOUND');
    expect((await read(id)).status).toBe('PROCESSING'); // never given up on automatically

    await abandonPayout(db, bank, id, admin.id);
    expect((await read(id)).status).toBe('FAILED');
    expect(await available(referrer.id)).toBe(20_000);
  });

  it('resends under the same id when Cashfree never received it', async () => {
    const { id, admin } = await approved();
    bank.lose = 'before';
    await sendPayout(db, bank, id, admin.id);
    await age(id);
    bank.lose = null;
    expect((await sendPayout(db, bank, id, admin.id)).status).toBe('PAID');
    expect([...bank.transfers.keys()]).toEqual([transferId(id)]);
  });

  it('refuses to cancel a transfer Cashfree has', async () => {
    const { id, admin, referrer } = await approved();
    bank.answer = pending;
    await sendPayout(db, bank, id, admin.id);
    await age(id);
    await expect(abandonPayout(db, bank, id, admin.id)).rejects.toThrow('cannot be cancelled');
    expect(await available(referrer.id)).toBe(0);
  });

  it('does not send to a suspended account', async () => {
    const { id, admin, referrer } = await approved();
    await db.user.update({ where: { id: referrer.id }, data: { status: 'SUSPENDED' } });
    await expect(sendPayout(db, bank, id, admin.id)).rejects.toThrow('suspended');
    expect(bank.sends).toBe(0);
  });
});

describe('after the money has gone', () => {
  it('puts a bank return back in the balance, found by the sweep', async () => {
    const { id, admin, referrer } = await approved();
    await sendPayout(db, bank, id, admin.id);
    bank.set(transferId(id), reversed);
    expect((await reconcilePayouts(db, bank)).failures).toBe(0);

    expect((await read(id)).status).toBe('REVERSED');
    expect(await available(referrer.id)).toBe(20_000);
  });

  it('raises an alert, not a second payment, if a failed transfer turns out paid', async () => {
    const { id, admin } = await approved('failure@upi');
    await sendPayout(db, bank, id, admin.id);
    bank.set(transferId(id), completed);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    await syncPayout(db, bank, id);

    expect((await read(id)).status).toBe('FAILED');
    expect(await db.auditLog.count({ where: { action: 'payout.mismatch' } })).toBe(1);
    errors.mockRestore();
  });
});

describe('webhooks', () => {
  const post = (event: object, secret = 'payout-secret') => {
    const raw = JSON.stringify(event);
    const timestamp = String(Date.now());
    return fetch(`${base}/webhooks/cashfree-payouts`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-webhook-timestamp': timestamp,
        'x-webhook-signature': createHmac('sha256', secret).update(timestamp + raw).digest('base64'),
      },
      body: raw,
    });
  };

  it('reads the real state back instead of believing the event', async () => {
    const { id, admin } = await approved();
    bank.answer = pending;
    await sendPayout(db, bank, id, admin.id);
    const claim = { type: 'TRANSFER_SUCCESS', data: { transfer_id: transferId(id), status: 'SUCCESS' } };

    expect((await post(claim, 'wrong')).status).toBe(403);
    expect((await post(claim)).status).toBe(200);
    expect((await read(id)).status).toBe('PROCESSING'); // the bank still says pending

    bank.set(transferId(id), completed);
    expect((await post({ ...claim, event_time: 'later' })).status).toBe(200);
    expect((await read(id)).status).toBe('PAID');
  });

  it('answers the dashboard test event and unknown transfers with 200', async () => {
    expect((await post({ type: 'LOW_BALANCE_ALERT', data: { current_balance: 5 } })).status).toBe(200);
    expect((await post({ type: 'TRANSFER_FAILED', data: { transfer_id: 'something-else' } })).status).toBe(200);
  });

  it('maps transfer ids back to payouts', () => {
    const id = randomUUID();
    expect(transferId(id)).toHaveLength(32);
    expect(payoutIdFrom(transferId(id))).toBe(id);
    expect(payoutIdFrom('nope')).toBeNull();
  });
});

describe('Cashfree requests', () => {
  it('signs with the public key and sends rupees', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      calls.push({ url: String(url), init: init! });
      return calls.length === 1
        ? Response.json({ status: 'RECEIVED', status_code: 'RECEIVED' })
        : Response.json({ code: 'transfer_id_not_found' }, { status: 404 });
    });
    const gateway = new CashfreePayoutGateway('sandbox', 'CF_ID', 'secret', publicKey.replaceAll('\n', '\\n'));
    await gateway.transfer({ transferId: 't1', beneficiaryId: 'b1', amountPaise: 19_950 });
    expect(await gateway.getTransfer('t1')).toBeNull();
    fake.mockRestore();

    expect(calls[0]!.url).toBe('https://sandbox.cashfree.com/payout/transfers');
    expect(JSON.parse(calls[0]!.init.body as string)).toMatchObject({ transfer_amount: 199.5, transfer_mode: 'upi' });
    const signature = Buffer.from((calls[0]!.init.headers as Record<string, string>)['x-cf-signature']!, 'base64');
    const opened = privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha1' }, signature);
    expect(opened.toString()).toMatch(/^CF_ID\.\d{10}$/);
  });
});
