import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const schema = z.object({
  PORT: z.coerce.number().default(4000),
  JWT_SECRET: z.string().min(32),
  DATA_KEY: z.string().refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64'),
  TRUST_PROXY_HOPS: z.coerce.number().default(1),
  AUTH_RATE_LIMIT: z.coerce.number().default(20), // per minute per IP

  AI_SERVICE_URL: z.url().default('http://127.0.0.1:8000'),
  AI_SERVICE_TOKEN: z.string().min(32),
  TASK_SECRET: z.string().min(32),

  STORAGE: z.enum(['local', 'r2']).default('local'),
  STORAGE_DIR: z.string().default(fileURLToPath(new URL('../../../.storage', import.meta.url))),
  R2_ACCOUNT_ID: z.string().default(''),
  R2_ACCESS_KEY_ID: z.string().default(''),
  R2_SECRET_ACCESS_KEY: z.string().default(''),
  R2_BUCKET: z.string().default(''),

  PAYMENTS: z.enum(['fake', 'cashfree-sandbox', 'cashfree-production']).default('fake'),
  CASHFREE_CLIENT_ID: z.string().default(''),
  CASHFREE_CLIENT_SECRET: z.string().default(''),
  CASHFREE_WEBHOOK_SECRET: z.string().default(''), // blank = use the client secret
  WEB_URL: z.url().default('http://localhost:3000'),
  // Hardware keys are tied to this address: the keys only work on the admin panel's own domain.
  ADMIN_URL: z.url().default('http://localhost:3001'),

  // off lets admins in with only a password, for local development. Production refuses it.
  ADMIN_2FA: z.enum(['on', 'off']).default('on'),

  // Payouts is a separate Cashfree product with its own keys.
  PAYOUTS: z.enum(['off', 'fake', 'cashfree-sandbox', 'cashfree-production']).default('fake'),
  CASHFREE_PAYOUT_CLIENT_ID: z.string().default(''),
  CASHFREE_PAYOUT_CLIENT_SECRET: z.string().default(''),
  CASHFREE_PAYOUT_PUBLIC_KEY: z.string().default(''), // PEM from the 2FA page; not needed with an IP whitelist

  // console prints emails to the log and is for development only.
  EMAIL: z.enum(['off', 'console', 'smtp']).default('console'),
  SMTP_HOST: z.string().default(''),
  SMTP_PORT: z.coerce.number().default(587),
  SMTP_USER: z.string().default(''),
  SMTP_PASSWORD: z.string().default(''),
  EMAIL_FROM: z.string().default(''), // blank = the SMTP user
  EMAIL_FROM_NAME: z.string().default('AI Video'),

  // Alerts to the Android app. fcm needs the Firebase project id.
  PUSH: z.enum(['off', 'console', 'fcm']).default('off'),
  FIREBASE_PROJECT_ID: z.string().default(''),

  QUEUE: z.enum(['local', 'cloud-tasks']).default('local'),
  CLOUD_TASKS_QUEUE: z.string().default(''), // projects/P/locations/L/queues/Q
  API_INTERNAL_URL: z.string().default(''), // public URL of this service
});

export const isProduction = () => process.env.NODE_ENV === 'production';

export function config() {
  const env = schema.parse(process.env);
  if (isProduction() && (env.STORAGE === 'local' || env.QUEUE === 'local')) {
    throw new Error('Production needs STORAGE=r2 and QUEUE=cloud-tasks');
  }
  if (isProduction() && env.ADMIN_2FA === 'off') throw new Error('Production requires admin 2FA');
  if (isProduction() && env.PAYMENTS === 'fake') throw new Error('Production cannot use fake payments');
  if (isProduction() && env.PAYOUTS === 'fake') throw new Error('Production cannot use fake payouts (use PAYOUTS=off)');
  if (isProduction() && env.EMAIL === 'console') throw new Error('Production cannot log emails (use smtp or off)');
  if (isProduction() && env.PUSH === 'console') throw new Error('Production cannot log push alerts (use fcm or off)');
  return env;
}
