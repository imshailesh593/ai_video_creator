import 'reflect-metadata';
import { Controller, Get, Inject, Module, type DynamicModule, type OnApplicationShutdown } from '@nestjs/common';
import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ThrottlerModule } from '@nestjs/throttler';
import cookieParser from 'cookie-parser';
import { raw } from 'express';
import helmet from 'helmet';
import { AdminController } from './admin.controller.js';
import { AdminBillingController } from './billing/admin-billing.controller.js';
import { BillingController, PlansController, WebhooksController } from './billing/billing.controller.js';
import { CashfreeGateway, FakeGateway, type PaymentGateway } from './billing/gateway.js';
import { AuthController } from './auth/auth.controller.js';
import { AuthService } from './auth/auth.service.js';
import { config } from './config.js';
import { ConsoleSender, OffSender, SmtpSender, type EmailSender } from './email/sender.js';
import { createDb, type Db } from './db.js';
import { ErrorFilter } from './http/errors.js';
import { AdminGuard, AuthGuard } from './http/guards.js';
import { WebAuthnService } from './auth/webauthn.js';
import { AdminToolsController, SiteController } from './admin/tools.controller.js';
import { AI, DB, EMAIL, GATEWAY, PAYOUT_GATEWAY, PUSH, QUEUE, STORAGE } from './http/tokens.js';
import { MeController } from './me.controller.js';
import { CashfreePayoutGateway, FakePayoutGateway, OffPayoutGateway, type PayoutGateway } from './payouts/gateway.js';
import { PayoutWebhookController } from './payouts/payout-webhook.controller.js';
import { ConsolePush, FcmSender, OffPush, type PushSender } from './push/sender.js';
import { HttpAiClient, type AiClient } from './videos/ai-client.js';
import { CloudTasksQueue, LocalQueue, type RenderQueue } from './videos/queue.js';
import { RenderRunner } from './videos/runner.js';
import { LocalStorage, R2Storage } from './videos/storage.js';
import { FilesController, TasksController } from './videos/system.controller.js';
import { VideosController } from './videos/videos.controller.js';

@Controller('health')
class HealthController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @Get()
  async health() {
    await this.db.$queryRaw`SELECT 1`;
    return { ok: true };
  }
}

function createStorage() {
  const env = config();
  return env.STORAGE === 'r2'
    ? new R2Storage(env.R2_BUCKET, env.R2_ACCOUNT_ID, env.R2_ACCESS_KEY_ID, env.R2_SECRET_ACCESS_KEY)
    : new LocalStorage(env.STORAGE_DIR, env.JWT_SECRET);
}

function createQueue(): RenderQueue {
  const env = config();
  return env.QUEUE === 'cloud-tasks'
    ? new CloudTasksQueue(env.CLOUD_TASKS_QUEUE, env.API_INTERNAL_URL, env.TASK_SECRET)
    : new LocalQueue();
}

function createGateway(): PaymentGateway {
  const env = config();
  if (env.PAYMENTS === 'fake') return new FakeGateway();
  const mode = env.PAYMENTS === 'cashfree-production' ? 'production' : 'sandbox';
  return new CashfreeGateway(mode, env.CASHFREE_CLIENT_ID, env.CASHFREE_CLIENT_SECRET);
}

function createPayoutGateway(): PayoutGateway {
  const env = config();
  if (env.PAYOUTS === 'fake') return new FakePayoutGateway();
  if (env.PAYOUTS === 'off') return new OffPayoutGateway();
  return new CashfreePayoutGateway(
    env.PAYOUTS === 'cashfree-production' ? 'production' : 'sandbox',
    env.CASHFREE_PAYOUT_CLIENT_ID,
    env.CASHFREE_PAYOUT_CLIENT_SECRET,
    env.CASHFREE_PAYOUT_PUBLIC_KEY,
  );
}

function createEmailSender(): EmailSender {
  const env = config();
  if (env.EMAIL === 'console') return new ConsoleSender();
  if (env.EMAIL === 'off') return new OffSender();
  const user = env.SMTP_USER;
  return new SmtpSender(env.SMTP_HOST, env.SMTP_PORT, user, env.SMTP_PASSWORD, env.EMAIL_FROM || user, env.EMAIL_FROM_NAME);
}

function createPushSender(): PushSender {
  const env = config();
  if (env.PUSH === 'console') return new ConsolePush();
  if (env.PUSH === 'off') return new OffPush();
  return new FcmSender(env.FIREBASE_PROJECT_ID);
}

/** Tests swap out the outside world. */
export interface Overrides {
  ai?: AiClient;
  queue?: RenderQueue;
  gateway?: PaymentGateway;
  payoutGateway?: PayoutGateway;
  email?: EmailSender;
  push?: PushSender;
}

@Module({})
class AppModule implements OnApplicationShutdown {
  constructor(@Inject(DB) private readonly db: Db) {}
  onApplicationShutdown() {
    return this.db.$disconnect();
  }

  static with(overrides: Overrides): DynamicModule {
    return {
      module: AppModule,
      imports: [ThrottlerModule.forRootAsync({ useFactory: () => [{ ttl: 60_000, limit: config().AUTH_RATE_LIMIT }] })],
      controllers: [
        HealthController, AuthController, MeController, AdminController,
        VideosController, TasksController, FilesController,
        PlansController, BillingController, WebhooksController, AdminBillingController,
        PayoutWebhookController, SiteController, AdminToolsController,
      ],
      providers: [
        { provide: DB, useFactory: () => createDb() },
        {
          provide: AI,
          useFactory: () => overrides.ai ?? new HttpAiClient(config().AI_SERVICE_URL, config().AI_SERVICE_TOKEN),
        },
        { provide: STORAGE, useFactory: createStorage },
        { provide: GATEWAY, useFactory: () => overrides.gateway ?? createGateway() },
        { provide: PAYOUT_GATEWAY, useFactory: () => overrides.payoutGateway ?? createPayoutGateway() },
        { provide: EMAIL, useFactory: () => overrides.email ?? createEmailSender() },
        { provide: PUSH, useFactory: () => overrides.push ?? createPushSender() },
        { provide: QUEUE, useFactory: () => overrides.queue ?? createQueue() },
        RenderRunner, AuthService, WebAuthnService, AuthGuard, AdminGuard,
      ],
    };
  }
}

export async function createApp(overrides: Overrides = {}) {
  const env = config(); // fail fast on bad configuration
  const app = await NestFactory.create<NestExpressApplication>(AppModule.with(overrides), {
    logger: ['error', 'warn'],
    rawBody: true, // webhook signatures cover the exact bytes received
  });
  // Browsers reach the API through each front end's same-origin proxy, so CORS stays off.
  app.set('trust proxy', env.TRUST_PROXY_HOPS);
  app.use(helmet());
  app.use(cookieParser());
  app.use('/assets', raw({ type: 'image/*', limit: '5mb' }));
  app.useGlobalFilters(new ErrorFilter(app.get(HttpAdapterHost).httpAdapter));
  app.enableShutdownHooks();
  return app;
}
