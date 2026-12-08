import { Controller, ForbiddenException, Headers, HttpCode, Inject, Post, Req, type RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { sha256 } from '../auth/crypto.js';
import { config } from '../config.js';
import type { Db } from '../db.js';
import { DB, PAYOUT_GATEWAY } from '../http/tokens.js';
import { verifyCashfreeSignature } from '../payments/cashfree-signature.js';
import type { PayoutGateway } from './gateway.js';
import { payoutIdFrom, syncPayout } from './transfers.js';

@Controller('webhooks')
export class PayoutWebhookController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(PAYOUT_GATEWAY) private readonly gateway: PayoutGateway,
  ) {}

  /** The event only tells us to look; the transfer's state is read back from Cashfree. */
  @Post('cashfree-payouts')
  @HttpCode(200)
  async receive(
    @Req() request: RawBodyRequest<Request>,
    @Headers('x-webhook-signature') signature = '',
    @Headers('x-webhook-timestamp') timestamp = '',
  ) {
    const raw = request.rawBody?.toString('utf8') ?? '';
    const secret = config().CASHFREE_PAYOUT_CLIENT_SECRET;
    if (!secret || !verifyCashfreeSignature(raw, timestamp, signature, secret)) throw new ForbiddenException();

    const event = JSON.parse(raw) as { type?: string; data?: { transfer_id?: string; current_balance?: unknown } };
    const key = { provider: 'cashfree-payouts', eventKey: sha256(raw) };
    const stored = await this.db.webhookEvent.upsert({
      where: { provider_eventKey: key },
      create: { ...key, payload: event as object },
      update: {},
    });
    if (stored.processedAt) return { ok: true };

    if (event.type === 'LOW_BALANCE_ALERT') {
      await this.db.auditLog.create({
        data: { action: 'payouts.lowBalance', target: 'cashfree', detail: { balance: String(event.data?.current_balance) } },
      });
    } else {
      const id = payoutIdFrom(String(event.data?.transfer_id ?? ''));
      if (id) await syncPayout(this.db, this.gateway, id);
    }
    await this.db.webhookEvent.update({ where: { id: stored.id }, data: { processedAt: new Date() } });
    return { ok: true };
  }
}
