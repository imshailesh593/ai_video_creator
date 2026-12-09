import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { issueInvoice, splitTax } from '../src/billing/invoices.js';
import { createDb } from '../src/db.js';
import { flushEmails, queueEmail } from '../src/email/outbox.js';
import type { EmailSender, Message } from '../src/email/sender.js';
import { requestPayout, transitionPayout } from '../src/payouts/payouts.js';
import { failRender } from '../src/videos/pipeline.js';

if (!/@(127\.0\.0\.1|localhost):/.test(process.env.DATABASE_URL ?? '')) {
  throw new Error('Tests only run against a local database');
}
process.env.AUTH_RATE_LIMIT = '1000';

class Mailbox implements EmailSender {
  readonly mode = 'console' as const;
  sent: Message[] = [];
  down = false;
  async send(message: Message) {
    if (this.down) throw new Error('mail server down');
    this.sent.push(message);
  }
}

const db = createDb();
const mail = new Mailbox();
let app: Awaited<ReturnType<typeof createApp>>;
let base: string;

beforeAll(async () => {
  app = await createApp({ email: mail, queue: { enqueue: async () => {} } });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
});
afterAll(async () => {
  await app.close();
  await db.$disconnect();
});
beforeEach(async () => {
  await db.$executeRawUnsafe('TRUNCATE "User", "AuditLog", "InvoiceCounter" CASCADE');
  mail.sent = [];
  mail.down = false;
});

async function call(path: string, body: object) {
  const response = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

const email = 'owner@example.com';
const oldPassword = 'correct-horse-battery';
const newPassword = 'a-brand-new-password';
const signUp = (address = email) => call('/auth/register', { email: address, name: 'Shop Owner', password: oldPassword });
/** Registering sends a verification email; most tests are about something else. */
const register = async () => {
  const response = await signUp();
  mail.sent = [];
  return response;
};
const forgot = (address = email) => call('/auth/forgot-password', { email: address });
const reset = (token: string, password = newPassword) => call('/auth/reset-password', { token, password });
const tokenIn = (message: Message) => /#token=([\w-]+)/.exec(message.text)![1]!;
const subjects = async () => (await db.email.findMany({ orderBy: { createdAt: 'asc' } })).map((e) => e.subject);

describe('password reset', () => {
  it('sets a new password, signs every device out and works once', async () => {
    const session = (await register()).body;
    expect((await forgot()).status).toBe(200);
    expect(mail.sent[0]!.to).toBe(email);
    const token = tokenIn(mail.sent[0]!);

    expect((await reset(token)).status).toBe(204);
    expect((await call('/auth/login', { email, password: oldPassword })).status).toBe(401);
    expect((await call('/auth/login', { email, password: newPassword })).status).toBe(200);
    expect((await call('/auth/refresh', { refreshToken: session.refreshToken })).status).toBe(401);
    expect((await reset(token, 'yet-another-password')).status).toBe(400);
    expect(await subjects()).toEqual(['Your password was changed']);
  });

  it('answers the same for unknown, suspended and admin accounts, and sends nothing', async () => {
    await register();
    await db.user.update({ where: { email }, data: { status: 'SUSPENDED' } });
    await db.user.create({ data: { email: 'admin@example.com', role: 'ADMIN', referralCode: randomUUID() } });
    for (const address of [email, 'admin@example.com', 'nobody@example.com']) {
      expect(await forgot(address)).toEqual({ status: 200, body: { ok: true } });
    }
    expect(mail.sent).toHaveLength(0);
  });

  it('does not fill an inbox when asked again and again', async () => {
    await register();
    await forgot();
    await forgot();
    expect(mail.sent).toHaveLength(1);
  });

  it('rejects an expired link', async () => {
    await register();
    await forgot();
    await db.passwordReset.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await reset(tokenIn(mail.sent[0]!))).status).toBe(400);
    expect((await call('/auth/login', { email, password: oldPassword })).status).toBe(200);
  });

  it('can be asked again at once if the email could not be sent', async () => {
    await register();
    mail.down = true;
    expect((await forgot()).status).toBe(200);
    mail.down = false;
    await forgot();
    expect(mail.sent).toHaveLength(1);
  });
});

describe('email verification', () => {
  const verify = (token: string) => call('/auth/verify-email', { token });
  const user = () => db.user.findUniqueOrThrow({ where: { email } });

  it('is sent at sign-up and confirms the address, also when the link is opened twice', async () => {
    await signUp();
    expect(mail.sent).toHaveLength(1);
    expect((await user()).emailVerifiedAt).toBeNull();

    const token = /#token=([\w-]+)/.exec(mail.sent[0]!.text)![1]!;
    expect((await verify(token)).status).toBe(204);
    expect((await user()).emailVerifiedAt).not.toBeNull();
    expect((await verify(token)).status).toBe(204);
    expect((await verify('not-a-real-token')).status).toBe(400);
  });

  it('rejects an expired link', async () => {
    await signUp();
    await db.emailVerification.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await verify(/#token=([\w-]+)/.exec(mail.sent[0]!.text)![1]!)).status).toBe(400);
    expect((await user()).emailVerifiedAt).toBeNull();
  });

  it('can be sent again, but not at once', async () => {
    const { body } = await signUp();
    const resend = () =>
      fetch(`${base}/auth/resend-verification`, { method: 'POST', headers: { authorization: `Bearer ${body.accessToken}` } });
    expect((await resend()).status).toBe(429);
    await db.emailVerification.updateMany({ data: { createdAt: new Date(Date.now() - 3 * 60_000) } });
    expect((await resend()).status).toBe(204);
    expect(mail.sent).toHaveLength(2);
  });

  it('is needed before a referral payout', async () => {
    const referrer = await db.user.create({ data: { email, referralCode: randomUUID() } });
    await expect(requestPayout(db, referrer.id)).rejects.toThrow('Confirm your email');
  });
});

describe('outbox', () => {
  const makeUser = () => db.user.create({ data: { email, referralCode: randomUUID() } });
  const queue = (userId: string) =>
    db.$transaction((tx) => queueEmail(tx, userId, 'once', { subject: 'Hello', text: 'Body' }));
  const due = () => db.email.updateMany({ data: { nextAttemptAt: new Date(Date.now() - 1000) } });

  it('sends each event once, even with two sweeps at the same moment', async () => {
    const user = await makeUser();
    await queue(user.id);
    await queue(user.id);
    await Promise.all([flushEmails(db, mail), flushEmails(db, mail)]);
    await flushEmails(db, mail);
    expect(mail.sent).toEqual([{ to: email, subject: 'Hello', text: 'Body' }]);
  });

  it('retries after a failure, then gives up', async () => {
    const user = await makeUser();
    await queue(user.id);
    mail.down = true;
    expect(await flushEmails(db, mail)).toEqual({ sent: 0, failed: 1 });
    expect(await flushEmails(db, mail)).toEqual({ sent: 0, failed: 0 }); // not due yet

    for (let attempt = 2; attempt <= 5; attempt++) {
      await due();
      await flushEmails(db, mail);
    }
    await due();
    mail.down = false;
    expect(await flushEmails(db, mail)).toEqual({ sent: 0, failed: 0 });
  });
});

describe('notifications', () => {
  const makeUser = () => db.user.create({ data: { email, referralCode: randomUUID() } });

  it('reports a paid payout', async () => {
    const user = await makeUser();
    const payout = await db.payout.create({
      data: { userId: user.id, status: 'PROCESSING', grossPaise: 20_000, netPaise: 20_000, entryIds: [] },
    });
    await transitionPayout(db, payout.id, 'PAID', { bankReference: 'UTR9' });
    await transitionPayout(db, payout.id, 'PAID', { bankReference: 'UTR9' }); // a repeated webhook
    expect(await subjects()).toEqual(['Referral payout sent: ₹200.00']);
  });

  it('reports an invoice', async () => {
    const user = await makeUser();
    const payment = await db.payment.create({
      data: { userId: user.id, amountPaise: 99_900, taxPaise: 0, status: 'PAID', cashfreePaymentId: randomUUID() },
    });
    const party = { gstin: '', stateCode: '27' };
    const invoice = await db.$transaction((tx) =>
      issueInvoice(tx, {
        kind: 'INVOICE', paymentId: payment.id, prefix: 'AV', at: new Date(),
        data: {
          seller: { legalName: 'Seller', address: 'Pune', ...party },
          buyer: { name: 'Buyer', email, ...party },
          description: 'Starter - monthly subscription', sac: '998314', rateBps: 0,
          grossPaise: 99_900, tax: splitTax(99_900, 0, true),
        },
      }),
    );
    expect(await subjects()).toEqual([`Payment received: invoice ${invoice.number}`]);
  });

  it('reports a video that could not be made', async () => {
    const user = await makeUser();
    const project = await db.videoProject.create({
      data: { userId: user.id, title: 'Diwali sale', brief: {}, targetSeconds: 30 },
    });
    const script = await db.script.create({ data: { projectId: project.id, version: 1, scenes: {} } });
    const job = await db.renderJob.create({
      data: { userId: user.id, scriptId: script.id, resolution: 'P360', creditCost: 0 },
    });
    await failRender(db, job.id, 'FAILED', 'model error');
    await failRender(db, job.id, 'FAILED', 'model error');
    expect(await subjects()).toEqual(['Your video could not be made']);
  });
});
