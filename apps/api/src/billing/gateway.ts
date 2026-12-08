/**
 * Everything we ask of Cashfree Subscriptions. Written from the 2026-01-01 API
 * docs; not yet run against a sandbox account.
 */
import { randomUUID } from 'node:crypto';

export interface NewSubscription {
  id: string; // our id, used as Cashfree's subscription_id
  planName: string;
  pricePaise: number;
  customer: { name: string; email: string; phone: string };
  returnUrl: string;
  firstRenewalAt: Date;
}

export interface GatewayPayment {
  cfPaymentId: string;
  paymentRef: string;
  type: 'AUTH' | 'CHARGE';
  status: string;
  amountPaise: number;
  at: Date;
}

export type RefundState = 'PENDING' | 'SUCCESS' | 'FAILED';

export interface PaymentGateway {
  readonly mode: 'fake' | 'sandbox' | 'production';
  createSubscription(input: NewSubscription): Promise<{ cfSubscriptionId: string; sessionId: string }>;
  /** Returns Cashfree's subscription_status, or null if it has no such subscription. */
  subscriptionStatus(id: string): Promise<string | null>;
  payments(id: string): Promise<GatewayPayment[]>;
  cancel(id: string): Promise<void>;
  refund(input: { subscriptionId: string; refundId: string; paymentRef: string; cfPaymentId: string; amountPaise: number }): Promise<RefundState>;
  /** null = Cashfree never received this refund. */
  refundStatus(subscriptionId: string, refundId: string): Promise<RefundState | null>;
}

export const refundState = (status: string): RefundState =>
  status.toUpperCase() === 'SUCCESS'
    ? 'SUCCESS'
    : ['FAILED', 'CANCEL', 'CANCELLED'].includes(status.toUpperCase())
      ? 'FAILED'
      : 'PENDING';

const rupeesToPaise = (value: unknown) => Math.round(Number(value) * 100);

export class CashfreeGateway implements PaymentGateway {
  private readonly base: string;

  constructor(
    readonly mode: 'sandbox' | 'production',
    private readonly clientId: string,
    private readonly clientSecret: string,
  ) {
    if (!clientId || !clientSecret) throw new Error('CASHFREE_CLIENT_ID and CASHFREE_CLIENT_SECRET are required');
    this.base = mode === 'production' ? 'https://api.cashfree.com/pg' : 'https://sandbox.cashfree.com/pg';
  }

  async createSubscription(input: NewSubscription) {
    const rupees = input.pricePaise / 100;
    const body = await this.call('POST', '/subscriptions', {
      subscription_id: input.id,
      customer_details: {
        customer_name: input.customer.name,
        customer_email: input.customer.email,
        customer_phone: input.customer.phone,
      },
      plan_details: {
        plan_name: input.planName.slice(0, 40),
        plan_type: 'PERIODIC',
        plan_currency: 'INR',
        plan_amount: rupees,
        plan_max_amount: rupees,
        plan_intervals: 1,
        plan_interval_type: 'MONTH',
      },
      // The first month is collected while the customer approves the mandate.
      // eNACH is left out because it cannot collect an amount at approval.
      authorization_details: { authorization_amount: rupees, authorization_amount_refund: false, payment_methods: ['upi', 'card'] },
      subscription_meta: { return_url: input.returnUrl },
      subscription_first_charge_time: input.firstRenewalAt.toISOString(),
    }, input.id);
    if (!body?.subscription_session_id) throw new Error('Cashfree did not return a checkout session');
    return { cfSubscriptionId: String(body.cf_subscription_id), sessionId: String(body.subscription_session_id) };
  }

  async subscriptionStatus(id: string) {
    const body = await this.call('GET', `/subscriptions/${id}`);
    return body ? String(body.subscription_status) : null;
  }

  async payments(id: string): Promise<GatewayPayment[]> {
    const body = await this.call('GET', `/subscriptions/${id}/payments`);
    return (Array.isArray(body) ? body : []).map((p) => ({
      cfPaymentId: String(p.cf_payment_id),
      paymentRef: String(p.payment_id),
      type: p.payment_type === 'AUTH' ? 'AUTH' : 'CHARGE',
      status: String(p.payment_status),
      amountPaise: rupeesToPaise(p.payment_amount),
      at: p.payment_initiated_date ? new Date(p.payment_initiated_date) : new Date(),
    }));
  }

  async cancel(id: string) {
    await this.call('POST', `/subscriptions/${id}/manage`, { subscription_id: id, action: 'CANCEL' }, `cancel-${id}`);
  }

  async refund(input: { subscriptionId: string; refundId: string; paymentRef: string; cfPaymentId: string; amountPaise: number }) {
    const body = await this.call('POST', `/subscriptions/${input.subscriptionId}/refunds`, {
      subscription_id: input.subscriptionId,
      payment_id: input.paymentRef,
      cf_payment_id: Number(input.cfPaymentId),
      refund_id: input.refundId,
      refund_amount: input.amountPaise / 100,
    }, input.refundId);
    return refundState(String(body?.refund_status));
  }

  async refundStatus(subscriptionId: string, refundId: string) {
    const body = await this.call('GET', `/subscriptions/${subscriptionId}/refunds/${refundId}`);
    return body ? refundState(String(body.refund_status)) : null;
  }

  private async call(method: string, path: string, body?: object, idempotencyKey: string = randomUUID()): Promise<any> {
    const response = await fetch(this.base + path, {
      method,
      headers: {
        'x-client-id': this.clientId,
        'x-client-secret': this.clientSecret,
        'x-api-version': '2026-01-01',
        ...(body ? { 'content-type': 'application/json', 'x-idempotency-key': idempotencyKey } : {}),
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 404 && method === 'GET') return null;
    const data = (await response.json().catch(() => null)) as { message?: string } | null;
    if (!response.ok) throw new Error(`Cashfree ${method} ${path} failed (${response.status}): ${data?.message ?? ''}`);
    return data;
  }
}

/** Development stand-in, kept in memory. No money moves. */
export class FakeGateway implements PaymentGateway {
  readonly mode = 'fake' as const;
  private readonly subscriptions = new Map<string, { status: string; pricePaise: number; payments: GatewayPayment[] }>();
  private readonly refunds = new Map<string, RefundState>();

  async createSubscription(input: NewSubscription) {
    this.subscriptions.set(input.id, { status: 'INITIALIZED', pricePaise: input.pricePaise, payments: [] });
    return { cfSubscriptionId: `fake_${input.id}`, sessionId: `fake_session_${input.id}` };
  }

  /** The customer approving the mandate, or a monthly renewal. */
  charge(id: string, status = 'SUCCESS', at = new Date()) {
    const subscription = this.subscriptions.get(id);
    if (!subscription) throw new Error('Unknown subscription (the fake gateway forgets on restart)');
    const first = subscription.payments.length === 0;
    if (status === 'SUCCESS') subscription.status = 'ACTIVE';
    const payment: GatewayPayment = {
      cfPaymentId: String(Math.floor(Math.random() * 1e12)),
      paymentRef: randomUUID(),
      type: first ? 'AUTH' : 'CHARGE',
      status,
      amountPaise: subscription.pricePaise,
      at,
    };
    subscription.payments.push(payment);
    return payment;
  }

  async subscriptionStatus(id: string) {
    return this.subscriptions.get(id)?.status ?? null;
  }
  async payments(id: string) {
    return this.subscriptions.get(id)?.payments ?? [];
  }
  async cancel(id: string) {
    const subscription = this.subscriptions.get(id);
    if (subscription) subscription.status = 'CANCELLED';
  }
  async refund({ refundId }: { refundId: string }) {
    this.refunds.set(refundId, 'SUCCESS');
    return 'SUCCESS' as const;
  }
  async refundStatus(_: string, refundId: string) {
    return this.refunds.get(refundId) ?? null;
  }
}
