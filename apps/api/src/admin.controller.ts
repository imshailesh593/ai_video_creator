import { BadRequestException, Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { cancelSubscription, LIVE } from './billing/billing.js';
import type { PaymentGateway } from './billing/gateway.js';
import { applyCredits } from './credits/credits.js';
import type { Db } from './db.js';
import { AdminGuard, AuthGuard, CurrentUser, type Principal } from './http/guards.js';
import { DB, GATEWAY, PAYOUT_GATEWAY } from './http/tokens.js';
import { Zod } from './http/validation.js';
import type { PayoutGateway } from './payouts/gateway.js';
import { approvePayout, transitionPayout } from './payouts/payouts.js';
import { abandonPayout, sendPayout, syncPayout } from './payouts/transfers.js';
import { ACTIVE, failRender, pipelineConfig, resolutionName } from './videos/pipeline.js';

const page = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
const userQuery = page.extend({ search: z.string().max(100).optional() });
const payoutQuery = page.extend({
  status: z.enum(['REQUESTED', 'APPROVED', 'PROCESSING', 'PAID', 'REJECTED', 'FAILED', 'REVERSED']).optional(),
});
const statusBody = z.object({ status: z.enum(['ACTIVE', 'SUSPENDED']) });
const creditBody = z.object({
  delta: z.number().int().min(-100_000).max(100_000).refine((v) => v !== 0, 'cannot be zero'),
});
const configBody = z.object({
  enabled: z.boolean(),
  commissionBps: z.number().int().min(0).max(5000),
  maxPaymentsPerReferee: z.number().int().min(1).nullable(),
  holdDays: z.number().int().min(0).max(180),
  minPayoutPaise: z.number().int().min(100).max(10_000_000),
  tdsRateBps: z.number().int().min(0).max(3000),
  tdsThresholdPaise: z.number().int().min(0).max(100_000_000),
});
const reasonBody = z.object({ reason: z.string().trim().min(3).max(300) });

const renderQuery = page.extend({
  status: z.enum(['QUEUED', 'GENERATING', 'STITCHING', 'COMPLETED', 'FAILED', 'BLOCKED']).optional(),
});
const pipelineBody = z.object({
  enabled: z.boolean(),
  videoModel: z.enum(['VEO', 'OMNI']),
  creditsPerSecond720: z.number().int().min(0).max(1000),
  creditsPerSecond1080: z.number().int().min(0).max(1000),
  dailyRenderLimit: z.number().int().min(1).max(1000),
  dailyScriptLimit: z.number().int().min(1).max(1000),
  providerDailyLimit: z.number().int().min(1).max(1_000_000),
  providerPerMinuteLimit: z.number().int().min(1).max(10_000),
});

const slice = (q: z.infer<typeof page>) => ({ skip: (q.page - 1) * q.pageSize, take: q.pageSize });

@Controller('admin')
@UseGuards(AuthGuard, AdminGuard)
export class AdminController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(GATEWAY) private readonly gateway: PaymentGateway,
    @Inject(PAYOUT_GATEWAY) private readonly payoutGateway: PayoutGateway,
  ) {}

  @Get('stats')
  async stats() {
    const [customers, openPayouts, unpaid] = await Promise.all([
      this.db.user.count({ where: { role: 'CUSTOMER' } }),
      this.db.payout.count({ where: { status: { in: ['REQUESTED', 'APPROVED', 'PROCESSING'] } } }),
      this.db.commissionEntry.aggregate({
        where: { OR: [{ payoutId: null }, { payout: { status: { not: 'PAID' } } }] },
        _sum: { amountPaise: true },
      }),
    ]);
    return { customers, openPayouts, unpaidCommissionPaise: unpaid._sum.amountPaise ?? 0 };
  }

  @Get('users')
  async users(@Query(new Zod(userQuery)) q: z.infer<typeof userQuery>) {
    const contains = { contains: q.search, mode: 'insensitive' as const };
    const where = q.search ? { OR: [{ email: contains }, { name: contains }] } : {};
    const [data, total] = await Promise.all([
      this.db.user.findMany({
        where,
        ...slice(q),
        orderBy: { createdAt: 'desc' },
        select: {
          id: true, name: true, email: true, role: true, status: true, createdAt: true,
          wallet: { select: { balance: true } },
          referredBy: { select: { email: true } },
          payoutProfile: { select: { legalName: true, panLast4: true, accountMasked: true, verifiedAt: true } },
          _count: { select: { referrals: true } },
        },
      }),
      this.db.user.count({ where }),
    ]);
    return { data, total };
  }

  @Patch('users/:id')
  async setStatus(
    @CurrentUser() admin: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new Zod(statusBody)) body: z.infer<typeof statusBody>,
  ) {
    if (id === admin.id) throw new BadRequestException('You cannot change your own status');
    // A suspended customer must not keep being charged.
    if (body.status === 'SUSPENDED') {
      const live = await this.db.subscription.findMany({ where: { userId: id, status: { in: LIVE } } });
      for (const subscription of live) await cancelSubscription(this.db, this.gateway, subscription);
    }
    await this.db.$transaction([
      this.db.user.update({ where: { id }, data: { status: body.status } }),
      this.db.session.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } }),
      this.log(admin, 'user.status', id, body),
    ]);
    return { id, status: body.status };
  }

  @Post('users/:id/credits')
  @HttpCode(200)
  async adjustCredits(
    @CurrentUser() admin: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new Zod(creditBody)) body: z.infer<typeof creditBody>,
  ) {
    await this.db.user.findUniqueOrThrow({ where: { id } });
    await applyCredits(this.db, {
      userId: id, delta: body.delta, reason: 'ADMIN_ADJUSTMENT', idempotencyKey: `admin:${randomUUID()}`,
    });
    await this.log(admin, 'user.credits', id, body);
    return { id };
  }

  @Post('users/:id/verify-payout-profile')
  @HttpCode(200)
  async verifyProfile(@CurrentUser() admin: Principal, @Param('id', ParseUUIDPipe) id: string) {
    await this.db.payoutProfile.update({ where: { userId: id }, data: { verifiedAt: new Date() } });
    await this.log(admin, 'payoutProfile.verify', id, {});
    return { id };
  }

  @Get('payouts')
  async payouts(@Query(new Zod(payoutQuery)) q: z.infer<typeof payoutQuery>) {
    const where = q.status ? { status: q.status } : {};
    const [data, total] = await Promise.all([
      this.db.payout.findMany({
        where,
        ...slice(q),
        orderBy: { createdAt: 'desc' },
        include: {
          user: { select: { email: true, name: true, payoutProfile: { select: { panLast4: true, accountMasked: true } } } },
        },
      }),
      this.db.payout.count({ where }),
    ]);
    return { data, total };
  }

  /** Approval releases the money: the transfer is sent straight away. */
  @Post('payouts/:id/approve')
  @HttpCode(200)
  async approve(@CurrentUser() admin: Principal, @Param('id', ParseUUIDPipe) id: string) {
    if (this.payoutGateway.mode === 'off') throw new BadRequestException('Payouts are not switched on yet');
    await approvePayout(this.db, id, admin.id);
    return sendPayout(this.db, this.payoutGateway, id, admin.id);
  }

  /** For a payout that was approved but not sent, or that Cashfree never received. */
  @Post('payouts/:id/send')
  @HttpCode(200)
  send(@CurrentUser() admin: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return sendPayout(this.db, this.payoutGateway, id, admin.id);
  }

  @Post('payouts/:id/check')
  @HttpCode(200)
  check(@CurrentUser() admin: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return syncPayout(this.db, this.payoutGateway, id, admin.id);
  }

  @Post('payouts/:id/abandon')
  @HttpCode(200)
  abandon(@CurrentUser() admin: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return abandonPayout(this.db, this.payoutGateway, id, admin.id);
  }

  @Post('payouts/:id/reject')
  @HttpCode(200)
  reject(
    @CurrentUser() admin: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new Zod(reasonBody)) body: z.infer<typeof reasonBody>,
  ) {
    return transitionPayout(this.db, id, 'REJECTED', { actorId: admin.id, ...body });
  }

  @Get('referral-config')
  referralConfig() {
    return this.db.referralConfig.upsert({ where: { id: 1 }, create: {}, update: {} });
  }

  @Put('referral-config')
  async saveConfig(@CurrentUser() admin: Principal, @Body(new Zod(configBody)) body: z.infer<typeof configBody>) {
    const [saved] = await this.db.$transaction([
      this.db.referralConfig.upsert({ where: { id: 1 }, create: body, update: body }),
      this.log(admin, 'referralConfig.update', '1', body),
    ]);
    return saved;
  }

  @Get('renders')
  async renders(@Query(new Zod(renderQuery)) q: z.infer<typeof renderQuery>) {
    const where = q.status ? { status: q.status } : {};
    const [rows, total] = await Promise.all([
      this.db.renderJob.findMany({
        where,
        ...slice(q),
        orderBy: { createdAt: 'desc' },
        include: {
          clips: { select: { status: true } },
          script: { select: { videoModel: true, project: { select: { title: true, user: { select: { email: true } } } } } },
        },
      }),
      this.db.renderJob.count({ where }),
    ]);
    const data = rows.map((r) => ({
      id: r.id,
      title: r.script.project.title,
      email: r.script.project.user.email,
      resolution: resolutionName(r.resolution),
      videoModel: r.script.videoModel,
      status: r.status,
      error: r.error,
      creditCost: r.creditCost,
      clipsDone: r.clips.filter((c) => c.status === 'COMPLETED').length,
      clipsTotal: r.clips.length,
      createdAt: r.createdAt,
    }));
    return { data, total };
  }

  /** For stuck jobs: ends them and returns the credits. */
  @Post('renders/:id/cancel')
  @HttpCode(200)
  async cancel(@CurrentUser() admin: Principal, @Param('id', ParseUUIDPipe) id: string) {
    const job = await this.db.renderJob.findUniqueOrThrow({ where: { id } });
    if (!ACTIVE.includes(job.status)) throw new BadRequestException(`This video is already ${job.status}`);
    await failRender(this.db, id, 'FAILED', 'Cancelled by an administrator');
    await this.log(admin, 'render.cancel', id, {});
    return { id };
  }

  @Get('pipeline-config')
  pipelineSettings() {
    return pipelineConfig(this.db);
  }

  @Put('pipeline-config')
  async savePipeline(@CurrentUser() admin: Principal, @Body(new Zod(pipelineBody)) body: z.infer<typeof pipelineBody>) {
    const [saved] = await this.db.$transaction([
      this.db.pipelineConfig.upsert({ where: { id: 1 }, create: body, update: body }),
      this.log(admin, 'pipelineConfig.update', '1', body),
    ]);
    return saved;
  }

  @Get('audit')
  async audit(@Query(new Zod(page)) q: z.infer<typeof page>) {
    const [data, total] = await Promise.all([
      this.db.auditLog.findMany({ ...slice(q), orderBy: { createdAt: 'desc' } }),
      this.db.auditLog.count(),
    ]);
    return { data, total };
  }

  private log(admin: Principal, action: string, target: string, detail: object) {
    return this.db.auditLog.create({ data: { actorId: admin.id, action, target, detail } });
  }
}
