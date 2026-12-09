import { payoutUpdate } from '../email/messages.js';
import { queueEmail } from '../email/outbox.js';
import { withUserLock, type Db, type Tx } from '../db.js';
import type { Payout, PayoutStatus } from '../generated/prisma/client.js';
import { isEnabled } from '../admin/flags.js';
import { PayoutError } from './errors.js';
import { computeTds, taxYear } from './tds.js';

export { PayoutError };

/** A referrer asks to withdraw everything that is past its hold period. */
export function requestPayout(db: Db, userId: string, now = new Date()): Promise<Payout> {
  return withUserLock(db, userId, async (tx) => {
    if (!(await isEnabled(tx, 'referralPayouts'))) throw new PayoutError('Payout requests are paused. Please try again later.');
    const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, include: { payoutProfile: true } });
    if (user.status !== 'ACTIVE') throw new PayoutError('Account is not active');
    if (!user.emailVerifiedAt) throw new PayoutError('Confirm your email address first. We sent you a link.');
    if (!user.payoutProfile?.verifiedAt) throw new PayoutError('Add and verify PAN and bank details first');

    const open = await tx.payout.count({
      where: { userId, status: { in: ['REQUESTED', 'APPROVED', 'PROCESSING'] } },
    });
    if (open > 0) throw new PayoutError('A payout is already in progress');

    const config = await tx.referralConfig.findUniqueOrThrow({ where: { id: 1 } });
    const entries = await tx.commissionEntry.findMany({
      where: { beneficiaryId: userId, payoutId: null, availableAt: { lte: now } },
    });
    const gross = entries.reduce((sum, e) => sum + e.amountPaise, 0);
    if (gross <= 0 || gross < config.minPayoutPaise) throw new PayoutError('Balance is below the minimum payout');

    const entryIds = entries.map((e) => e.id);
    const payout = await tx.payout.create({ data: { userId, grossPaise: gross, netPaise: gross, entryIds } });
    await tx.commissionEntry.updateMany({ where: { id: { in: entryIds } }, data: { payoutId: payout.id } });
    return payout;
  });
}

/** Admin approval. TDS is fixed here, and late refunds are deducted first. */
export async function approvePayout(db: Db, payoutId: string, adminId: string, now = new Date()): Promise<Payout> {
  const { userId } = await db.payout.findUniqueOrThrow({ where: { id: payoutId } });

  return withUserLock(db, userId, async (tx) => {
    const admin = await tx.user.findUnique({ where: { id: adminId } });
    if (admin?.role !== 'ADMIN' || admin.status !== 'ACTIVE' || !admin.totpEnabledAt) {
      throw new PayoutError('Only an active admin with 2FA can approve payouts');
    }
    if (adminId === userId) throw new PayoutError('Admins cannot approve their own payout');

    const payout = await tx.payout.findUniqueOrThrow({ where: { id: payoutId } });
    if (payout.status !== 'REQUESTED') throw new PayoutError(`Payout is ${payout.status}`);
    const referrer = await tx.user.findUniqueOrThrow({ where: { id: userId }, include: { payoutProfile: true } });
    if (referrer.status !== 'ACTIVE' || !referrer.payoutProfile?.verifiedAt) {
      throw new PayoutError('The account is suspended or its payout details are not verified');
    }

    // Refunds that arrived after the request.
    await tx.commissionEntry.updateMany({
      where: { beneficiaryId: userId, payoutId: null, kind: 'REVERSAL', availableAt: { lte: now } },
      data: { payoutId },
    });
    const entries = await tx.commissionEntry.findMany({ where: { payoutId } });
    const gross = entries.reduce((sum, e) => sum + e.amountPaise, 0);
    if (gross <= 0) throw new PayoutError('Refunds have cancelled this payout; reject it');

    const year = taxYear(now);
    const config = await tx.referralConfig.findUniqueOrThrow({ where: { id: 1 } });
    const prior = await tx.payout.aggregate({
      where: { userId, taxYear: year, status: { in: ['APPROVED', 'PROCESSING', 'PAID'] } },
      _sum: { grossPaise: true, tdsPaise: true },
    });
    const tds = computeTds({
      grossPaise: gross,
      priorGrossPaise: prior._sum.grossPaise ?? 0,
      priorTdsPaise: prior._sum.tdsPaise ?? 0,
      rateBps: config.tdsRateBps,
      thresholdPaise: config.tdsThresholdPaise,
    });

    // Banks cannot send less than ₹1.
    if (gross - tds > 0 && gross - tds < 100) throw new PayoutError('Less than ₹1 is left after TDS; reject it for now');

    await audit(tx, adminId, 'payout.approve', payoutId, { gross, tds });
    return tx.payout.update({
      where: { id: payoutId },
      data: {
        status: 'APPROVED',
        grossPaise: gross,
        tdsPaise: tds,
        netPaise: gross - tds,
        taxYear: year,
        entryIds: entries.map((e) => e.id),
        approvedById: adminId,
        approvedAt: now,
      },
    });
  });
}

type Outcome = 'PROCESSING' | 'PAID' | 'REJECTED' | 'FAILED' | 'REVERSED';

const allowedFrom: Record<Outcome, PayoutStatus[]> = {
  PROCESSING: ['APPROVED'],
  PAID: ['PROCESSING'],
  REJECTED: ['REQUESTED', 'APPROVED'],
  FAILED: ['APPROVED', 'PROCESSING'],
  REVERSED: ['PAID'], // bank returned the money
};

/**
 * Moves a payout forward. Repeating the same outcome is a no-op (webhooks
 * retry); an impossible move throws so that someone looks at it.
 */
export async function transitionPayout(
  db: Db,
  payoutId: string,
  to: Outcome,
  info: { actorId?: string; bankReference?: string; reason?: string } = {},
): Promise<Payout> {
  const { userId } = await db.payout.findUniqueOrThrow({ where: { id: payoutId } });

  return withUserLock(db, userId, async (tx) => {
    const payout = await tx.payout.findUniqueOrThrow({ where: { id: payoutId } });
    if (payout.status === to) return payout;
    if (!allowedFrom[to].includes(payout.status)) {
      throw new PayoutError(`Cannot move payout from ${payout.status} to ${to}`);
    }

    // The money did not reach the referrer: put it back in their balance.
    if (to === 'REJECTED' || to === 'FAILED' || to === 'REVERSED') {
      await tx.commissionEntry.updateMany({ where: { payoutId }, data: { payoutId: null } });
    }

    await audit(tx, info.actorId, `payout.${to.toLowerCase()}`, payoutId, { from: payout.status });
    const updated = await tx.payout.update({
      where: { id: payoutId },
      data: {
        status: to,
        bankReference: info.bankReference,
        failureReason: info.reason,
        paidAt: to === 'PAID' ? new Date() : undefined,
      },
    });
    if (to === 'PAID' || to === 'FAILED' || to === 'REJECTED' || to === 'REVERSED') {
      await queueEmail(tx, userId, `payout:${payoutId}:${to}`, payoutUpdate(to, updated));
    }
    return updated;
  });
}

function audit(tx: Tx, actorId: string | undefined, action: string, target: string, detail: object) {
  return tx.auditLog.create({ data: { actorId, action, target, detail } });
}
