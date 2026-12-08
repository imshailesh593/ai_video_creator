import {
  Body, ConflictException, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Put, Query, UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { Db } from '../db.js';
import { Prisma } from '../generated/prisma/client.js';
import { AdminGuard, AuthGuard, CurrentUser, type Principal } from '../http/guards.js';
import { DB, GATEWAY } from '../http/tokens.js';
import { Zod } from '../http/validation.js';
import { invoicePdf } from './billing.controller.js';
import { requestRefund } from './billing.js';
import type { PaymentGateway } from './gateway.js';
import { GSTIN, STATE_NAMES } from './invoices.js';

const planBody = z.object({
  code: z.string().trim().regex(/^[a-z0-9-]{2,30}$/, 'Small letters, numbers and hyphens'),
  name: z.string().trim().min(2).max(40),
  // UPI Autopay needs the customer's PIN on every debit above ₹15,000.
  pricePaise: z.number().int().min(100).max(1_500_000),
  gstRateBps: z.number().int().min(0).max(2800),
  monthlyCredits: z.number().int().min(0).max(1_000_000),
  dailyVideoLimit: z.number().int().min(1).max(1000),
  maxResolution: z.enum(['360p', '720p', '1080p']),
  active: z.boolean(),
});
const settingsBody = z
  .object({
    legalName: z.string().trim().min(2).max(120).regex(/^[\x20-\x7E]+$/, 'Use English letters'),
    address: z.string().trim().min(5).max(300).regex(/^[\x20-\x7E\n]+$/, 'Use English letters'),
    gstin: z.union([z.literal(''), z.string().trim().toUpperCase().regex(GSTIN, 'Enter a valid GSTIN')]),
    stateCode: z.string().refine((v) => v in STATE_NAMES, 'Unknown state'),
    sac: z.string().trim().regex(/^\d{4,8}$/),
    // Number is prefix + "C" + "/26-27/000001", within GST's 16 characters.
    prefix: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,2}$/, 'One or two letters'),
  })
  .refine((v) => !v.gstin || v.gstin.startsWith(v.stateCode), { message: 'GSTIN does not match the state', path: ['gstin'] });
const refundBody = z.object({ amountPaise: z.number().int().min(100) });
const page = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

@Controller('admin')
@UseGuards(AuthGuard, AdminGuard)
export class AdminBillingController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(GATEWAY) private readonly gateway: PaymentGateway,
  ) {}

  @Get('plans')
  async plans() {
    const data = await this.db.plan.findMany({ orderBy: { pricePaise: 'asc' } });
    return { data, total: data.length };
  }

  @Post('plans')
  createPlan(@CurrentUser() admin: Principal, @Body(new Zod(planBody)) body: z.infer<typeof planBody>) {
    return this.savePlan(admin, body);
  }

  @Put('plans/:id')
  updatePlan(
    @CurrentUser() admin: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new Zod(planBody)) body: z.infer<typeof planBody>,
  ) {
    return this.savePlan(admin, body, id);
  }

  @Get('payments')
  async payments(@Query(new Zod(page)) q: z.infer<typeof page>) {
    const [rows, total] = await Promise.all([
      this.db.payment.findMany({
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        orderBy: { createdAt: 'desc' },
        include: {
          user: { select: { email: true } },
          subscription: { select: { plan: { select: { name: true } } } },
          refunds: { select: { amountPaise: true, status: true } },
          invoices: { select: { id: true, number: true } },
        },
      }),
      this.db.payment.count(),
    ]);
    const sum = (list: { amountPaise: number }[]) => list.reduce((total, r) => total + r.amountPaise, 0);
    const data = rows.map((p) => ({
      id: p.id,
      email: p.user.email,
      plan: p.subscription?.plan.name ?? '',
      amountPaise: p.amountPaise,
      taxPaise: p.taxPaise,
      refundedPaise: sum(p.refunds.filter((r) => r.status === 'SUCCESS')),
      pendingRefundPaise: sum(p.refunds.filter((r) => r.status === 'PENDING')),
      paidAt: p.paidAt,
      invoices: p.invoices,
    }));
    return { data, total };
  }

  @Post('payments/:id/refund')
  @HttpCode(200)
  async refund(
    @CurrentUser() admin: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new Zod(refundBody)) body: z.infer<typeof refundBody>,
  ) {
    await this.log(admin, 'payment.refund', id, body);
    return requestRefund(this.db, this.gateway, id, body.amountPaise);
  }

  @Get('invoices/:id/pdf')
  invoice(@Param('id', ParseUUIDPipe) id: string) {
    return invoicePdf(this.db, { id });
  }

  @Get('invoice-settings')
  settings() {
    return this.db.invoiceSettings.upsert({ where: { id: 1 }, create: {}, update: {} });
  }

  @Put('invoice-settings')
  async saveSettings(@CurrentUser() admin: Principal, @Body(new Zod(settingsBody)) body: z.infer<typeof settingsBody>) {
    const [saved] = await this.db.$transaction([
      this.db.invoiceSettings.upsert({ where: { id: 1 }, create: body, update: body }),
      this.log(admin, 'invoiceSettings.update', '1', body),
    ]);
    return saved;
  }

  private async savePlan(admin: Principal, body: z.infer<typeof planBody>, id?: string) {
    try {
      const plan = id
        ? await this.db.plan.update({ where: { id }, data: body })
        : await this.db.plan.create({ data: body });
      await this.log(admin, id ? 'plan.update' : 'plan.create', plan.id, body);
      return plan;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('A plan with this code already exists');
      }
      throw error;
    }
  }

  private log(admin: Principal, action: string, target: string, detail: object) {
    return this.db.auditLog.create({ data: { actorId: admin.id, action, target, detail } });
  }
}
