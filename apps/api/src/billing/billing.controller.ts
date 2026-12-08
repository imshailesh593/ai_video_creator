import {
  BadRequestException, Body, Controller, ForbiddenException, Get, Headers, HttpCode, Inject, NotFoundException, Param,
  ParseUUIDPipe, Post, Put, Req, StreamableFile, UseGuards, type RawBodyRequest,
} from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { sha256 } from '../auth/crypto.js';
import { config } from '../config.js';
import type { Db } from '../db.js';
import { AuthGuard, CurrentUser, type Principal } from '../http/guards.js';
import { DB, GATEWAY } from '../http/tokens.js';
import { Zod } from '../http/validation.js';
import { verifyCashfreeSignature } from '../payments/cashfree-signature.js';
import { cancelSubscription, entitlement, LIVE, recordRefund, subscribe, syncSubscription } from './billing.js';
import { FakeGateway, refundState, type PaymentGateway } from './gateway.js';
import { GSTIN, renderInvoicePdf, STATE_NAMES } from './invoices.js';

const profileBody = z
  .object({
    // The PDF uses a Latin font, so billing names are entered in English letters.
    name: z.string().trim().min(2).max(100).regex(/^[\x20-\x7E]+$/, 'Use English letters'),
    phone: z.string().trim().regex(/^[6-9]\d{9}$/, 'Enter a 10-digit mobile number'),
    stateCode: z.string().refine((v) => v in STATE_NAMES, 'Choose a state'),
    gstin: z.union([z.literal(''), z.string().trim().toUpperCase().regex(GSTIN, 'Enter a valid GSTIN')]).default(''),
  })
  .refine((v) => !v.gstin || v.gstin.startsWith(v.stateCode), {
    message: 'GSTIN does not match the state',
    path: ['gstin'],
  });
const subscribeBody = z.object({ planId: z.uuid() });

const publicPlan = {
  id: true, name: true, pricePaise: true, monthlyCredits: true, dailyVideoLimit: true, maxResolution: true,
} as const;

export async function invoicePdf(db: Db, where: { id: string; payment?: { userId: string } }) {
  const invoice = await db.invoice.findFirst({ where });
  if (!invoice) throw new NotFoundException('Invoice not found');
  return new StreamableFile(await renderInvoicePdf(invoice), {
    type: 'application/pdf',
    disposition: `attachment; filename="${invoice.number.replaceAll('/', '-')}.pdf"`,
  });
}

@Controller('plans')
export class PlansController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @Get()
  list() {
    return this.db.plan.findMany({ where: { active: true }, orderBy: { pricePaise: 'asc' }, select: publicPlan });
  }
}

@Controller('billing')
@UseGuards(AuthGuard)
export class BillingController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(GATEWAY) private readonly gateway: PaymentGateway,
  ) {}

  @Get()
  async overview(@CurrentUser() { id }: Principal) {
    const [profile, current, live, invoices] = await Promise.all([
      this.db.billingProfile.findUnique({ where: { userId: id } }),
      entitlement(this.db, id),
      this.db.subscription.findFirst({
        where: { userId: id, status: { in: LIVE } },
        orderBy: { createdAt: 'desc' },
        include: { plan: true },
      }),
      this.db.invoice.findMany({
        where: { payment: { userId: id } },
        orderBy: { issuedAt: 'desc' },
        take: 100,
        select: { id: true, number: true, kind: true, issuedAt: true, data: true },
      }),
    ]);
    return {
      mode: this.gateway.mode,
      profile: profile && { name: profile.name, phone: profile.phone, stateCode: profile.stateCode, gstin: profile.gstin },
      states: STATE_NAMES,
      access: current && { planName: current.plan.name, until: current.currentPeriodEnd },
      subscription: live && { id: live.id, planId: live.planId, planName: live.plan.name, status: live.status, pricePaise: live.pricePaise },
      invoices: invoices.map((i) => ({
        id: i.id,
        number: i.number,
        kind: i.kind,
        issuedAt: i.issuedAt,
        totalPaise: (i.data as { grossPaise: number }).grossPaise,
      })),
    };
  }

  @Put('profile')
  async saveProfile(@CurrentUser() { id }: Principal, @Body(new Zod(profileBody)) body: z.infer<typeof profileBody>) {
    await this.db.billingProfile.upsert({ where: { userId: id }, create: { userId: id, ...body }, update: body });
    return { saved: true };
  }

  @Post('subscribe')
  async start(@CurrentUser() { id }: Principal, @Body(new Zod(subscribeBody)) body: z.infer<typeof subscribeBody>) {
    const result = await subscribe(this.db, this.gateway, id, body.planId, config().WEB_URL);
    return { subscriptionId: result.id, sessionId: result.sessionId, mode: this.gateway.mode };
  }

  /** Called when the customer returns from checkout, in case the webhook is slow. */
  @Post('sync')
  @HttpCode(200)
  async sync(@CurrentUser() { id }: Principal) {
    const mine = await this.db.subscription.findMany({
      where: { userId: id, status: { in: LIVE } },
      select: { id: true },
    });
    for (const subscription of mine) {
      await syncSubscription(this.db, this.gateway, subscription.id).catch((e) => console.error('sync', e));
    }
    return { ok: true };
  }

  @Post('cancel')
  @HttpCode(200)
  async cancel(@CurrentUser() { id }: Principal) {
    const live = await this.db.subscription.findMany({ where: { userId: id, status: { in: LIVE } } });
    if (!live.length) throw new BadRequestException('You have no plan to cancel');
    for (const subscription of live) await cancelSubscription(this.db, this.gateway, subscription);
    return { ok: true };
  }

  @Get('invoices/:id/pdf')
  invoice(@CurrentUser() { id: userId }: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return invoicePdf(this.db, { id, payment: { userId } });
  }

  /** Stands in for Cashfree's checkout page during development. */
  @Post('dev/pay')
  @HttpCode(200)
  async devPay(@CurrentUser() { id }: Principal) {
    if (!(this.gateway instanceof FakeGateway)) throw new NotFoundException();
    const pending = await this.db.subscription.findFirst({
      where: { userId: id, status: 'PENDING' },
      orderBy: { createdAt: 'desc' },
    });
    if (!pending) throw new BadRequestException('Nothing to pay');
    this.gateway.charge(pending.id);
    await syncSubscription(this.db, this.gateway, pending.id);
    return { ok: true };
  }
}

@Controller('webhooks')
export class WebhooksController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(GATEWAY) private readonly gateway: PaymentGateway,
  ) {}

  @Post('cashfree')
  @HttpCode(200)
  async cashfree(
    @Req() request: RawBodyRequest<Request>,
    @Headers('x-webhook-signature') signature = '',
    @Headers('x-webhook-timestamp') timestamp = '',
  ) {
    const raw = request.rawBody?.toString('utf8') ?? '';
    const secret = config().CASHFREE_WEBHOOK_SECRET || config().CASHFREE_CLIENT_SECRET;
    // No timestamp window: replaying a genuine event changes nothing, while a
    // window could reject a late delivery we would never receive again.
    if (!secret || !verifyCashfreeSignature(raw, timestamp, signature, secret)) throw new ForbiddenException();

    const event = JSON.parse(raw) as { type?: string; data?: Record<string, any> };
    const key = { provider: 'cashfree', eventKey: sha256(raw) };
    const stored = await this.db.webhookEvent.upsert({
      where: { provider_eventKey: key },
      create: { ...key, payload: event as object },
      update: {},
    });
    if (stored.processedAt) return { ok: true };

    await this.handle(event.type ?? '', event.data ?? {});
    await this.db.webhookEvent.update({ where: { id: stored.id }, data: { processedAt: new Date() } });
    return { ok: true };
  }

  private async handle(type: string, data: Record<string, any>) {
    if (type === 'SUBSCRIPTION_REFUND_STATUS') {
      const payment = await this.db.payment.findUnique({ where: { cashfreePaymentId: String(data.cf_payment_id) } });
      if (!payment) return console.error(`refund webhook for unknown payment ${data.cf_payment_id}`);
      return recordRefund(this.db, {
        paymentId: payment.id,
        refundId: String(data.refund_id),
        amountPaise: Math.round(Number(data.refund_amount) * 100),
        status: refundState(String(data.refund_status)),
      });
    }
    // Anything else about a subscription: ask Cashfree what is true now.
    const id = String(data.subscription_details?.subscription_id ?? data.subscription_id ?? '');
    if (z.uuid().safeParse(id).success) await syncSubscription(this.db, this.gateway, id);
  }
}
