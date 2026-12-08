import { withUserLock, type Db } from '../db.js';

const DAY_MS = 86_400_000;

/**
 * Brings the commission ledger in line with a payment and its refunds.
 * Safe to call any number of times and in any webhook order, so both the
 * payment and the refund webhook handlers call just this.
 */
export async function syncCommission(db: Db, paymentId: string): Promise<void> {
  const payment = await db.payment.findUniqueOrThrow({
    where: { id: paymentId },
    include: { user: { include: { referredBy: true } } },
  });
  const referrer = payment.user.referredBy;
  if (payment.status !== 'PAID' || !payment.paidAt || !referrer) return;
  const paidAt = payment.paidAt;

  await withUserLock(db, referrer.id, async (tx) => {
    let commission = await tx.commissionEntry.findFirst({ where: { paymentId, kind: 'COMMISSION' } });

    if (!commission) {
      const config = await tx.referralConfig.findUnique({ where: { id: 1 } });
      if (!config?.enabled || referrer.status !== 'ACTIVE') return;

      if (config.maxPaymentsPerReferee !== null) {
        const earned = await tx.commissionEntry.count({
          where: { sourceUserId: payment.userId, kind: 'COMMISSION' },
        });
        if (earned >= config.maxPaymentsPerReferee) return;
      }

      const base = payment.amountPaise - payment.taxPaise;
      const amountPaise = Math.floor((base * config.commissionBps) / 10_000);
      if (amountPaise <= 0) return;

      commission = await tx.commissionEntry.create({
        data: {
          beneficiaryId: referrer.id,
          sourceUserId: payment.userId,
          paymentId,
          kind: 'COMMISSION',
          amountPaise,
          availableAt: new Date(paidAt.getTime() + config.holdDays * DAY_MS),
        },
      });
    }

    const refunds = await tx.refund.findMany({
      where: { paymentId, status: 'SUCCESS' },
      include: { commissionEntry: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    let reversed = refunds.reduce((sum, r) => sum - (r.commissionEntry?.amountPaise ?? 0), 0);
    let refunded = refunds.filter((r) => r.commissionEntry).reduce((sum, r) => sum + r.amountPaise, 0);

    for (const refund of refunds.filter((r) => !r.commissionEntry)) {
      refunded += refund.amountPaise;
      // Cumulative rounding: partial refunds never reverse more than was earned.
      const target = Math.round(
        (commission.amountPaise * Math.min(refunded, payment.amountPaise)) / payment.amountPaise,
      );
      const amount = target - reversed;
      reversed = target;
      await tx.commissionEntry.create({
        data: {
          beneficiaryId: commission.beneficiaryId,
          sourceUserId: payment.userId,
          paymentId,
          refundId: refund.id,
          kind: 'REVERSAL',
          amountPaise: -amount,
          availableAt: commission.availableAt,
        },
      });
    }
  });
}

/** What a referrer sees on their dashboard. */
export async function earningsSummary(db: Db, userId: string, now = new Date()) {
  const sum = async (where: object) =>
    (await db.commissionEntry.aggregate({ where: { beneficiaryId: userId, ...where }, _sum: { amountPaise: true } }))
      ._sum.amountPaise ?? 0;

  return {
    onHoldPaise: await sum({ payoutId: null, availableAt: { gt: now } }),
    availablePaise: await sum({ payoutId: null, availableAt: { lte: now } }),
    inPayoutPaise: await sum({ payout: { status: { in: ['REQUESTED', 'APPROVED', 'PROCESSING'] } } }),
    paidPaise: await sum({ payout: { status: 'PAID' } }),
  };
}
