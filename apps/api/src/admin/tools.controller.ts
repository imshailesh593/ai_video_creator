import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Inject, Param, Put, Query, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { WebAuthnService } from '../auth/webauthn.js';
import type { Db } from '../db.js';
import { AdminGuard, AuthGuard, CurrentUser, type Principal } from '../http/guards.js';
import { AI, DB } from '../http/tokens.js';
import { Zod } from '../http/validation.js';
import type { AiClient } from '../videos/ai-client.js';
import { invoiceExport, monthlyAccounts, recurringRevenue } from './accounting.js';
import { FLAGS, flagKeys, flagStates, setFlag, type FlagKey } from './flags.js';
import { systemHealth } from './health.js';
import { publicSite, siteSettings } from './site.js';

const flagBody = z.object({ enabled: z.boolean() });
const siteBody = z.object({
  siteName: z.string().trim().min(1).max(60),
  supportEmail: z.union([z.literal(''), z.email().max(120)]),
  supportPhone: z.string().trim().max(30),
  announcement: z.string().trim().max(300),
});
const monthQuery = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) });

/** What customers and visitors may see. No sign-in needed. */
@Controller('site')
export class SiteController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @Get()
  get() {
    return publicSite(this.db);
  }
}

@Controller('admin')
@UseGuards(AuthGuard, AdminGuard)
export class AdminToolsController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AI) private readonly ai: AiClient,
    @Inject(WebAuthnService) private readonly webauthn: WebAuthnService,
  ) {}

  @Get('health')
  health() {
    return systemHealth(this.db, this.ai);
  }

  /** The admin's own second factors: whether the authenticator app is on, and which security keys are registered. */
  @Get('security')
  security(@CurrentUser() admin: Principal) {
    return this.webauthn.list(admin.id);
  }

  @Delete('security/keys/:id')
  @HttpCode(200)
  async removeKey(@CurrentUser() admin: Principal, @Param('id') id: string) {
    await this.webauthn.remove(admin.id, id);
    await this.db.auditLog.create({ data: { actorId: admin.id, action: 'securityKey.remove', target: id, detail: {} } });
    return this.webauthn.list(admin.id);
  }

  @Get('flags')
  async flags() {
    const states = await flagStates(this.db);
    return flagKeys.map((key) => ({ key, label: FLAGS[key].label, help: FLAGS[key].help, enabled: states[key] }));
  }

  @Put('flags/:key')
  async setFlag(
    @CurrentUser() admin: Principal,
    @Param('key') key: string,
    @Body(new Zod(flagBody)) body: z.infer<typeof flagBody>,
  ) {
    if (!(flagKeys as string[]).includes(key)) throw new BadRequestException('Unknown switch');
    await this.db.$transaction([
      setFlag(this.db, key as FlagKey, body.enabled),
      this.db.auditLog.create({ data: { actorId: admin.id, action: 'featureFlag.set', target: key, detail: body } }),
    ]);
    return this.flags();
  }

  @Get('site')
  site() {
    return siteSettings(this.db);
  }

  @Put('site')
  async saveSite(@CurrentUser() admin: Principal, @Body(new Zod(siteBody)) body: z.infer<typeof siteBody>) {
    const [saved] = await this.db.$transaction([
      this.db.siteSettings.upsert({ where: { id: 1 }, create: body, update: body }),
      this.db.auditLog.create({ data: { actorId: admin.id, action: 'siteSettings.update', target: '1', detail: body } }),
    ]);
    return saved;
  }

  @Get('accounting')
  async accounting() {
    const [recurring, months] = await Promise.all([recurringRevenue(this.db), monthlyAccounts(this.db)]);
    return { recurring, months };
  }

  /** Invoices and credit notes of one month as CSV text, for the accountant. */
  @Get('accounting/export')
  async export(@Query(new Zod(monthQuery)) q: z.infer<typeof monthQuery>) {
    return { filename: `invoices-${q.month}.csv`, csv: await invoiceExport(this.db, q.month) };
  }
}
