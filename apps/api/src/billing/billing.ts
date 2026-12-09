/**
 * Subscriptions, payments and refunds. Cashfree is the source of truth: a
 * webhook or a scheduled sweep only prompts us to ask it what happened, and
 * everything recorded here is safe to record again.
 */
import { randomUUID } from 'node:crypto';
import { applyCreditsTx } from '../credits/credits.js';
import { withUserLock, type Db, type Tx } from '../db.js';
import type { Subscription, SubscriptionStatus } from '../generated/prisma/client.js';
import { isEnabled } from '../admin/flags.js';
import { syncCommission } from '../referrals/commissions.js';
import type { GatewayPayment, PaymentGateway, RefundState } from './gateway.js';
import { issueInvoice, splitTax, type InvoiceData } from './invoices.js';

export class BillingError extends Error {}

export const LIVE: SubscriptionStatus[] = ['PENDING', 'ACTIVE', 'PAST_DUE'];
/** A renewal can reach us a day or two after the month ends. */
const GRACE_MS = 3 * 86_400_000;

export function addMonth(date: Date): Date {
  const next = new Date(date);
  next.setUTCDate(1);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const lastDay = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate();
  next.setUTCDate(Math.min(date.getUTCDate(), lastDay));
  return next;
}

function localStatus(remote: string): SubscriptionStatus {
  if (remote === 'ACTIVE') return 'ACTIVE';
  if (['INITIALIZED', 'BANK_APPROVAL_PENDING'].includes(remote)) return 'PENDING';
  if (['CANCELLED', 'CUSTOMER_CANCELLED'].includes(remote)) return 'CANCELLED';
  if (['COMPLETED', 'EXPIRED', 'LINK_EXPIRED'].includes(remote)) return 'EXPIRED';
  return 'PAST_DUE'; // ON_HOLD, PAUSED, CUSTOMER_PAUSED, CARD_EXPIRED and anything new
}

/** The plan whose paid period covers now, if any. */
export async function entitlement(db: Db | Tx, userId: string, now = new Date()) {
  const subscriptions = await db.subscription.findMany({
    where: { userId, currentPeriodEnd: { gt: new Date(now.getTime() - GRACE_MS) } },
    include: { plan: true },
    orderBy: { createdAt: 'desc' },
  });
  return (
    subscriptions.find((s) => s.currentPeriodEnd! > now || s.status === 'ACTIVE') ?? null
  );
}

export async function subscribe(db: Db, gateway: PaymentGateway, userId: string, planId: string, webUrl: string) {
  if (!(await isEnabled(db, 'checkout'))) throw new BillingError('New subscriptions are paused. Please try again later.');
  const plan = await db.plan.findFirst({ where: { id: planId, active: true } });
  if (!plan) throw new BillingError('This plan is not available');
  const seller = await db.invoiceSettings.findUnique({ where: { id: 1 } });
  if (!seller?.legalName || !seller.address) throw new BillingError('Payments are not open yet');
  const user = await db.user.findUniqueOrThrow({ where: { id: userId }, include: { billingProfile: true } });
  if (!user.billingProfile || !user.email) throw new BillingError('Add your billing details first');

  // An earlier checkout may have been paid without us hearing about it yet.
  const earlier = await db.subscription.findMany({ where: { userId, status: 'PENDING' } });
  for (const subscription of earlier) await syncSubscription(db, gateway, subscription.id);

  const live = await db.subscription.findFirst({ where: { userId, status: { in: LIVE } }, orderBy: { createdAt: 'desc' } });
  if (live && live.status !== 'PENDING') throw new BillingError('Cancel your current plan before choosing another');
  if (live) {
    const fresh = Date.now() - live.createdAt.getTime() < 60 * 60_000;
    if (live.planId === planId && fresh && live.checkoutSessionId) return { sessionId: live.checkoutSessionId, id: live.id };
    await cancelSubscription(db, gateway, live);
  }

  const created = await withUserLock(db, userId, async (tx) => {
    if (await tx.subscription.count({ where: { userId, status: { in: LIVE } } })) {
      throw new BillingError('A checkout is already starting. Try again in a moment.');
    }
    return tx.subscription.create({
      data: {
        userId,
        planId,
        pricePaise: plan.pricePaise,
        gstRateBps: plan.gstRateBps,
        monthlyCredits: plan.monthlyCredits,
      },
    });
  });

  try {
    const { cfSubscriptionId, sessionId } = await gateway.createSubscription({
      id: created.id,
      planName: plan.name,
      pricePaise: plan.pricePaise,
      customer: { name: user.billingProfile.name, email: user.email, phone: user.billingProfile.phone },
      returnUrl: `${webUrl}/dashboard/billing?returned=1`,
      firstRenewalAt: addMonth(new Date()),
    });
    await db.subscription.update({
      where: { id: created.id },
      data: { cashfreeSubscriptionId: cfSubscriptionId, checkoutSessionId: sessionId },
    });
    return { sessionId, id: created.id };
  } catch (error) {
    await db.subscription.update({ where: { id: created.id }, data: { status: 'CANCELLED' } });
    console.error('Cashfree subscription could not be created', error);
    throw new BillingError('The payment provider is not responding. Please try again.');
  }
}

/** Stops future charges. Access continues to the end of the paid month. */
export async function cancelSubscription(db: Db, gateway: PaymentGateway, subscription: Subscription) {
  try {
    await gateway.cancel(subscription.id);
  } catch (error) {
    // Never claim "cancelled" while Cashfree may still charge the customer.
    const remote = await gateway.subscriptionStatus(subscription.id).catch(() => undefined);
    if (remote !== null && (remote === undefined || LIVE.includes(localStatus(remote)))) {
      console.error(`could not cancel subscription ${subscription.id}`, error);
      throw new BillingError('Could not cancel with the payment provider. Please try again.');
    }
  }
  await db.subscription.update({ where: { id: subscription.id }, data: { status: 'CANCELLED' } });
}

/** Records a successful monthly payment: credits, invoice, access and commission, once. */
async function recordPayment(db: Db, subscription: Subscription, incoming: GatewayPayment) {
  const payment = await withUserLock(db, subscription.userId, async (tx) => {
    const existing = await tx.payment.findUnique({ where: { cashfreePaymentId: incoming.cfPaymentId } });
    if (existing) return existing;

    // One at a time: a transaction has a single database connection.
    const seller = await tx.invoiceSettings.findUniqueOrThrow({ where: { id: 1 } });
    const user = await tx.user.findUniqueOrThrow({ where: { id: subscription.userId }, include: { billingProfile: true } });
    const plan = await tx.plan.findUniqueOrThrow({ where: { id: subscription.planId } });
    const buyer = user.billingProfile!;
    const rateBps = seller.gstin ? subscription.gstRateBps : 0;
    const tax = splitTax(incoming.amountPaise, rateBps, buyer.stateCode === seller.stateCode);

    const created = await tx.payment.create({
      data: {
        userId: user.id,
        subscriptionId: subscription.id,
        status: 'PAID',
        amountPaise: incoming.amountPaise,
        taxPaise: tax.taxPaise,
        cashfreePaymentId: incoming.cfPaymentId,
        paymentRef: incoming.paymentRef,
        paidAt: incoming.at,
      },
    });
    if (subscription.monthlyCredits > 0) {
      await applyCreditsTx(tx, {
        userId: user.id,
        delta: subscription.monthlyCredits,
        reason: 'PLAN_GRANT',
        idempotencyKey: `plan:${created.id}`,
      });
    }
    await issueInvoice(tx, {
      kind: 'INVOICE',
      paymentId: created.id,
      prefix: seller.prefix,
      at: new Date(),
      data: {
        seller: { legalName: seller.legalName, address: seller.address, gstin: seller.gstin, stateCode: seller.stateCode },
        buyer: { name: buyer.name, email: user.email!, stateCode: buyer.stateCode, gstin: buyer.gstin },
        description: `${plan.name} - monthly subscription`,
        sac: seller.sac,
        rateBps,
        grossPaise: incoming.amountPaise,
        tax,
      },
    });

    const end = addMonth(incoming.at);
    const current = await tx.subscription.findUniqueOrThrow({ where: { id: subscription.id } });
    if (!current.currentPeriodEnd || current.currentPeriodEnd < end) {
      await tx.subscription.update({ where: { id: subscription.id }, data: { currentPeriodEnd: end } });
    }
    return created;
  });

  await syncCommission(db, payment.id); // separate lock: it is the referrer's money
}

/** Asks Cashfree about one subscription and records whatever is new. */
export async function syncSubscription(db: Db, gateway: PaymentGateway, subscriptionId: string) {
  const subscription = await db.subscription.findUnique({ where: { id: subscriptionId } });
  if (!subscription) return;
  const remote = await gateway.subscriptionStatus(subscriptionId);
  if (remote === null) return;

  for (const payment of await gateway.payments(subscriptionId)) {
    if (payment.status !== 'SUCCESS') continue;
    // A token authorisation (smaller than the price) is not a month's payment.
    if (payment.amountPaise < subscription.pricePaise) continue;
    await recordPayment(db, subscription, payment);
  }
  // Write only real changes: `updatedAt` decides how long the sweep keeps checking.
  const status = localStatus(remote);
  await db.subscription.updateMany({ where: { id: subscriptionId, status: { not: status } }, data: { status } });
}

/** Applies a refund's outcome. On success: take back credits, issue a credit note, reverse commission. */
export async function recordRefund(
  db: Db,
  input: { paymentId: string; refundId: string; amountPaise: number; status: RefundState },
) {
  const { userId } = await db.payment.findUniqueOrThrow({ where: { id: input.paymentId } });

  await withUserLock(db, userId, async (tx) => {
    const payment = await tx.payment.findUniqueOrThrow({
      where: { id: input.paymentId },
      include: { subscription: true, invoices: { where: { kind: 'INVOICE' } }, refunds: true },
    });
    const existing = payment.refunds.find((r) => r.cashfreeRefundId === input.refundId);
    if (existing?.status === 'SUCCESS') return;

    const others = payment.refunds
      .filter((r) => r.status === 'SUCCESS')
      .reduce((sum, r) => sum + r.amountPaise, 0);
    const amountPaise = Math.min(input.amountPaise, payment.amountPaise - others);
    if (amountPaise <= 0) return;

    const refund = await tx.refund.upsert({
      where: { cashfreeRefundId: input.refundId },
      create: { paymentId: payment.id, cashfreeRefundId: input.refundId, amountPaise, status: input.status },
      update: { status: input.status },
    });
    if (input.status !== 'SUCCESS') return;

    const share = amountPaise / payment.amountPaise;
    // Credits already spent cannot be taken back; the balance never goes negative.
    const wallet = await tx.creditWallet.findUnique({ where: { userId } });
    const claw = Math.min(wallet?.balance ?? 0, Math.round((payment.subscription?.monthlyCredits ?? 0) * share));
    if (claw > 0) {
      await applyCreditsTx(tx, {
        userId,
        delta: -claw,
        reason: 'ADMIN_ADJUSTMENT',
        idempotencyKey: `refund-credits:${refund.id}`,
      });
    }

    const invoice = payment.invoices[0];
    if (invoice) {
      const original = invoice.data as unknown as InvoiceData;
      const tax = splitTax(amountPaise, original.rateBps, original.tax.igstPaise === 0);
      const seller = await tx.invoiceSettings.findUniqueOrThrow({ where: { id: 1 } });
      await issueInvoice(tx, {
        kind: 'CREDIT_NOTE',
        paymentId: payment.id,
        refundId: refund.id,
        prefix: seller.prefix,
        at: new Date(),
        data: { ...original, grossPaise: amountPaise, tax, againstNumber: invoice.number, description: `Refund: ${original.description}` },
      });
    }

    // A full refund of the month in progress ends access now (no renewal grace).
    // Refunding an older month leaves the current one alone.
    const end = payment.subscription?.currentPeriodEnd;
    if (others + amountPaise === payment.amountPaise && payment.paidAt && end && end <= addMonth(payment.paidAt)) {
      await tx.subscription.update({ where: { id: payment.subscriptionId! }, data: { currentPeriodEnd: null } });
    }
  });

  await syncCommission(db, input.paymentId);
}

/** Admin refund. The amount is reserved first, so two clicks cannot refund twice. */
export async function requestRefund(db: Db, gateway: PaymentGateway, paymentId: string, amountPaise: number) {
  const found = await db.payment.findUniqueOrThrow({ where: { id: paymentId } });
  const refundId = `rf_${randomUUID().replaceAll('-', '')}`;

  const payment = await withUserLock(db, found.userId, async (tx) => {
    const current = await tx.payment.findUniqueOrThrow({ where: { id: paymentId }, include: { refunds: true } });
    const taken = current.refunds.filter((r) => r.status !== 'FAILED').reduce((sum, r) => sum + r.amountPaise, 0);
    if (current.status !== 'PAID' || !current.subscriptionId || !current.paymentRef) {
      throw new BillingError('This payment cannot be refunded here');
    }
    if (amountPaise > current.amountPaise - taken) throw new BillingError('That is more than is left to refund');
    await tx.refund.create({ data: { paymentId, cashfreeRefundId: refundId, amountPaise, status: 'PENDING' } });
    return current;
  });

  let status: RefundState;
  try {
    status = await gateway.refund({
      subscriptionId: payment.subscriptionId!,
      refundId,
      paymentRef: payment.paymentRef!,
      cfPaymentId: payment.cashfreePaymentId,
      amountPaise,
    });
  } catch (error) {
    // Unknown outcome: leave it PENDING and let the sweep ask Cashfree.
    console.error(`refund ${refundId} unconfirmed`, error);
    return { status: 'PENDING' as const };
  }
  await recordRefund(db, { paymentId, refundId, amountPaise, status });
  return { status };
}

/** The safety net: Cashfree does not resend subscription webhooks. */
export async function reconcile(db: Db, gateway: PaymentGateway) {
  let failures = 0;
  const attempt = async (work: () => Promise<unknown>) => {
    try {
      await work();
    } catch (error) {
      failures++;
      console.error('billing reconciliation', error);
    }
  };

  const recent = new Date(Date.now() - 45 * 86_400_000);
  const subscriptions = await db.subscription.findMany({
    where: { OR: [{ status: { in: LIVE } }, { updatedAt: { gt: recent } }] },
    select: { id: true },
  });
  for (const { id } of subscriptions) await attempt(() => syncSubscription(db, gateway, id));

  const pending = await db.refund.findMany({
    where: { status: 'PENDING', createdAt: { lt: new Date(Date.now() - 60_000) } },
    include: { payment: true },
  });
  for (const refund of pending) {
    await attempt(async () => {
      const state = await gateway.refundStatus(refund.payment.subscriptionId!, refund.cashfreeRefundId);
      if (state === 'PENDING') return;
      await recordRefund(db, {
        paymentId: refund.paymentId,
        refundId: refund.cashfreeRefundId,
        amountPaise: refund.amountPaise,
        status: state ?? 'FAILED', // Cashfree never received it
      });
    });
  }
  return { checked: subscriptions.length, refunds: pending.length, failures };
}
