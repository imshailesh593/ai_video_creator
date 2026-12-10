import {
  Body, Controller, ForbiddenException, Get, Headers, HttpCode, Inject, NotFoundException, Post, Query, Req, Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { reconcile } from '../billing/billing.js';
import type { PaymentGateway } from '../billing/gateway.js';
import { config } from '../config.js';
import type { PayoutGateway } from '../payouts/gateway.js';
import { reconcilePayouts } from '../payouts/transfers.js';
import type { Db } from '../db.js';
import { recordTask } from '../admin/tasks.js';
import { flushNotifications } from '../email/notify.js';
import type { EmailSender } from '../email/sender.js';
import type { PushSender } from '../push/sender.js';
import { DB, EMAIL, GATEWAY, PAYOUT_GATEWAY, PUSH, STORAGE } from '../http/tokens.js';
import { Zod } from '../http/validation.js';
import { RenderRunner } from './runner.js';
import { deleteOldClips } from './retention.js';
import { LocalStorage, type Storage } from './storage.js';

const taskBody = z.object({ jobId: z.uuid() });

function assertTaskSecret(given: string | undefined) {
  const digest = (v: string) => createHash('sha256').update(v).digest();
  if (!timingSafeEqual(digest(given ?? ''), digest(config().TASK_SECRET))) throw new ForbiddenException();
}

/** Called by Cloud Tasks and Cloud Scheduler, never by customers. */
@Controller('internal/tasks')
export class TasksController {
  constructor(
    @Inject(RenderRunner) private readonly runner: RenderRunner,
    @Inject(DB) private readonly db: Db,
    @Inject(GATEWAY) private readonly gateway: PaymentGateway,
    @Inject(PAYOUT_GATEWAY) private readonly payouts: PayoutGateway,
    @Inject(EMAIL) private readonly email: EmailSender,
    @Inject(STORAGE) private readonly storage: Storage,
    @Inject(PUSH) private readonly push: PushSender,
  ) {}

  /** Sends queued notification emails and app alerts. Schedule every minute. */
  @Post('email-sync')
  @HttpCode(200)
  emailSync(@Headers('x-task-secret') secret: string) {
    assertTaskSecret(secret);
    return recordTask(this.db, 'email-sync', () => flushNotifications(this.db, this.email, this.push));
  }

  /** Catches missed payout webhooks and bank returns. Schedule every 15 minutes. */
  @Post('payout-sync')
  @HttpCode(200)
  payoutSync(@Headers('x-task-secret') secret: string) {
    assertTaskSecret(secret);
    return recordTask(this.db, 'payout-sync', () => reconcilePayouts(this.db, this.payouts));
  }

  /** Cashfree does not resend subscription webhooks. Schedule hourly. */
  @Post('billing-sync')
  @HttpCode(200)
  billing(@Headers('x-task-secret') secret: string) {
    assertTaskSecret(secret);
    return recordTask(this.db, 'billing-sync', () => reconcile(this.db, this.gateway));
  }

  /** Deletes raw clips older than 30 days. Schedule daily. */
  @Post('cleanup')
  @HttpCode(200)
  cleanup(@Headers('x-task-secret') secret: string) {
    assertTaskSecret(secret);
    return recordTask(this.db, 'cleanup', () => deleteOldClips(this.db, this.storage));
  }

  @Post('render')
  @HttpCode(200)
  async render(@Headers('x-task-secret') secret: string, @Body(new Zod(taskBody)) body: z.infer<typeof taskBody>) {
    assertTaskSecret(secret);
    await this.runner.step(body.jobId);
    return { ok: true };
  }

  /** Re-queues jobs whose task was lost. Schedule every 15 minutes. */
  @Post('sweep')
  @HttpCode(200)
  async sweep(@Headers('x-task-secret') secret: string) {
    assertTaskSecret(secret);
    return recordTask(this.db, 'sweep', async () => ({ requeued: await this.runner.sweep() }));
  }
}

/** Signed file links for local development; production links go straight to R2. */
@Controller('files')
export class FilesController {
  constructor(
    @Inject(STORAGE) private readonly storage: Storage,
    @Inject(DB) private readonly db: Db,
  ) {}

  @Get('*path')
  file(@Req() request: Request, @Res() response: Response, @Query() query: Record<string, string>) {
    const key = request.path.replace(/^\/files\//, '');
    if (
      !(this.storage instanceof LocalStorage) ||
      !this.storage.verify(key, Number(query.expires), String(query.signature))
    ) {
      throw new NotFoundException();
    }
    if (query.download) response.attachment(String(query.download));
    // The storage folder is called ".storage", so dotfiles must be allowed.
    response.sendFile(this.storage.path(key), { dotfiles: 'allow' }, (error) => {
      if (error && !response.headersSent) response.status(404).end();
    });
  }
}
