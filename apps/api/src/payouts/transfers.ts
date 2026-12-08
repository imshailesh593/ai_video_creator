/**
 * Moving the money. Rules that keep a referrer from being paid twice:
 * - a payout is PROCESSING before Cashfree is called, and its transfer id never changes;
 * - only Cashfree's answer moves it to PAID or FAILED; silence leaves it reserved;
 * - sending again or giving up first asks Cashfree, under a lease.
 */
import type { Db } from '../db.js';
import type { Payout } from '../generated/prisma/client.js';
import { PayoutError } from './errors.js';
import type { PayoutGateway, TransferState } from './gateway.js';
import { transitionPayout } from './payouts.js';

const LEASE_MS = 2 * 60_000;
/** A request that timed out may still reach Cashfree for a short while. */
const SETTLE_MS = 10 * 60_000;
/** A bank can return money after reporting success. */
const REVERSAL_WATCH_MS = 30 * 86_400_000;

export const transferId = (payoutId: string) => payoutId.replaceAll('-', '');
export const payoutIdFrom = (id: string) =>
  /^[0-9a-f]{32}$/.test(id) ? id.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5') : null;

/** Status codes that say the UPI id or its account is the problem. */
const WRONG_UPI_CODES = [
  'INVALID_BENE_VPA', 'VPA_INVALID', 'INVALID_BENE_ACCOUNT_OR_IFSC', 'INVALID_ACCOUNT_FAIL',
  'ACCOUNT_BLOCKED', 'NRE_ACCOUNT_FAIL', 'BENE_NOT_EXIST', 'BENE_BLACKLISTED',
];
/** Status codes that say the referrer's bank turned the money away. */
const REFUSED_BY_BANK_CODES = [
  'BENE', 'BENE_BANK_DECLINED', 'BENEFICIARY_BANK_OFFLINE', 'DEST_LIMIT_REACHED', 'RETURNED_FROM_BENEFICIARY',
];

/**
 * What the referrer is told. Any other code, such as our Cashfree balance running
 * out, is not theirs to fix; admins see the code itself in providerStatus.
 */
function failureText(status: string, statusCode = '') {
  const what = status === 'REVERSED' ? 'The bank returned the money.' : 'The transfer did not go through.';
  const next = WRONG_UPI_CODES.includes(statusCode)
    ? 'Check your UPI ID, then request it again.'
    : REFUSED_BY_BANK_CODES.includes(statusCode)
      ? 'Your bank did not accept it. Try again in a day, or use a different UPI ID.'
      : 'Please request it again later.';
  return `${what} The amount is back in your balance. ${next}`;
}

const read = (db: Db, id: string) => db.payout.findUniqueOrThrow({ where: { id } });
const note = (db: Db, id: string, providerStatus: string) =>
  db.payout.update({ where: { id }, data: { providerStatus: providerStatus.slice(0, 200) } });

/** Makes the payout agree with what Cashfree says about its transfer. */
async function apply(db: Db, payoutId: string, transfer: TransferState, actorId?: string): Promise<Payout> {
  const { status, statusCode, utr } = transfer;
  await note(db, payoutId, `${status} ${statusCode}`.trim());
  const payout = await read(db, payoutId);

  // The same id was already used: that earlier transfer decides, not this reply.
  if (statusCode === 'DUPLICATE_TRANSFER') return payout;

  const paid = status === 'SUCCESS' && statusCode === 'COMPLETED';
  const failed = ['FAILED', 'REJECTED', 'MANUALLY_REJECTED'].includes(status);

  if (paid && ['FAILED', 'REJECTED'].includes(payout.status)) {
    // Should be impossible. The balance was given back, so a person must look.
    console.error(`PAYOUT MISMATCH ${payoutId}: Cashfree paid a payout we hold as ${payout.status}`);
    await db.auditLog.create({ data: { actorId, action: 'payout.mismatch', target: payoutId, detail: { status, statusCode, utr } } });
    return payout;
  }
  if (paid && payout.status === 'PROCESSING') {
    return transitionPayout(db, payoutId, 'PAID', { actorId, bankReference: utr });
  }
  if (status === 'REVERSED' && payout.status === 'PAID') {
    return transitionPayout(db, payoutId, 'REVERSED', { actorId, reason: failureText(status, statusCode) });
  }
  if ((failed || status === 'REVERSED') && payout.status === 'PROCESSING') {
    return transitionPayout(db, payoutId, 'FAILED', { actorId, reason: failureText(status, statusCode) });
  }
  return payout; // still with the bank
}

/** Only one request at a time may send or abandon a payout. */
async function withLease<T>(db: Db, payoutId: string, work: () => Promise<T>): Promise<T> {
  const claimed = await db.payout.updateMany({
    where: { id: payoutId, OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }] },
    data: { leaseUntil: new Date(Date.now() + LEASE_MS) },
  });
  if (!claimed.count) throw new PayoutError('This payout is being worked on. Try again in a minute.');
  try {
    return await work();
  } finally {
    await db.payout.update({ where: { id: payoutId }, data: { leaseUntil: null } });
  }
}

/** Sends an approved payout, or sends again one that Cashfree never received. */
export function sendPayout(db: Db, gateway: PayoutGateway, payoutId: string, actorId: string): Promise<Payout> {
  if (gateway.mode === 'off') throw new PayoutError('Payouts are not switched on yet');

  return withLease(db, payoutId, async () => {
    const payout = await db.payout.findUniqueOrThrow({
      where: { id: payoutId },
      include: { user: { include: { payoutProfile: true } } },
    });
    const profile = payout.user.payoutProfile;
    if (payout.status !== 'APPROVED' && payout.status !== 'PROCESSING') {
      throw new PayoutError(`Payout is ${payout.status}`);
    }
    if (payout.user.status !== 'ACTIVE' || !profile?.verifiedAt) {
      throw new PayoutError('The account is suspended or its payout details are not verified');
    }

    if (payout.status === 'PROCESSING') {
      const existing = await gateway.getTransfer(transferId(payoutId));
      if (existing) return apply(db, payoutId, existing, actorId);
      assertSettled(payout);
    }

    await transitionPayout(db, payoutId, 'PROCESSING', { actorId });

    // TDS can take the whole amount; then there is nothing to transfer.
    if (payout.netPaise === 0) {
      return transitionPayout(db, payoutId, 'PAID', { actorId, bankReference: 'Fully deducted as TDS' });
    }

    await db.payout.update({ where: { id: payoutId }, data: { sentAt: new Date() } });
    let result: TransferState;
    try {
      result = await gateway.transfer({
        transferId: transferId(payoutId),
        beneficiaryId: profile.cashfreeBeneficiaryId,
        amountPaise: payout.netPaise,
      });
    } catch (error) {
      console.error(`transfer for payout ${payoutId} unconfirmed`, error);
      return note(db, payoutId, `UNCONFIRMED ${(error as Error).message}`);
    }
    return apply(db, payoutId, result, actorId);
  });
}

function assertSettled(payout: Payout) {
  if (payout.sentAt && Date.now() - payout.sentAt.getTime() < SETTLE_MS) {
    throw new PayoutError('Sent a few minutes ago. Wait ten minutes before trying again.');
  }
}

/** Gives up on a transfer Cashfree never received; the money returns to the balance. */
export function abandonPayout(db: Db, gateway: PayoutGateway, payoutId: string, actorId: string): Promise<Payout> {
  return withLease(db, payoutId, async () => {
    const payout = await read(db, payoutId);
    if (payout.status !== 'PROCESSING') throw new PayoutError(`Payout is ${payout.status}`);
    const existing = await gateway.getTransfer(transferId(payoutId));
    if (existing) {
      await apply(db, payoutId, existing, actorId);
      throw new PayoutError('Cashfree has this transfer, so it cannot be cancelled here');
    }
    assertSettled(payout);
    return transitionPayout(db, payoutId, 'FAILED', { actorId, reason: failureText('FAILED') });
  });
}

/** Asks Cashfree about a payout. Safe to call at any time, any number of times. */
export async function syncPayout(db: Db, gateway: PayoutGateway, payoutId: string, actorId?: string) {
  const payout = await db.payout.findUnique({ where: { id: payoutId } });
  if (!payout || !payout.sentAt) return payout;
  const transfer = await gateway.getTransfer(transferId(payoutId));
  if (transfer) return apply(db, payoutId, transfer, actorId);
  if (payout.status === 'PROCESSING' && Date.now() - payout.sentAt.getTime() >= SETTLE_MS) {
    return note(db, payoutId, 'NOT_FOUND');
  }
  return payout;
}

/** The safety net for missed webhooks. */
export async function reconcilePayouts(db: Db, gateway: PayoutGateway) {
  if (gateway.mode === 'off') return { checked: 0, failures: 0 };
  const payouts = await db.payout.findMany({
    where: {
      sentAt: { not: null },
      OR: [{ status: 'PROCESSING' }, { status: 'PAID', paidAt: { gt: new Date(Date.now() - REVERSAL_WATCH_MS) } }],
    },
    select: { id: true },
  });
  let failures = 0;
  for (const { id } of payouts) {
    try {
      await syncPayout(db, gateway, id);
    } catch (error) {
      failures++;
      console.error(`payout reconciliation ${id}`, error);
    }
  }
  return { checked: payouts.length, failures };
}
