import {
  BadRequestException, ConflictException, ForbiddenException, HttpException, Inject, Injectable, ServiceUnavailableException, UnauthorizedException,
} from '@nestjs/common';
import { hash, verify } from 'argon2';
import { SignJWT, jwtVerify } from 'jose';
import { randomUUID } from 'node:crypto';
import { isEnabled } from '../admin/flags.js';
import { config } from '../config.js';
import type { Db } from '../db.js';
import { Prisma, type User } from '../generated/prisma/client.js';
import { passwordChanged, passwordReset, verifyEmail } from '../email/messages.js';
import { queueEmail } from '../email/outbox.js';
import type { EmailSender } from '../email/sender.js';
import { DB, EMAIL } from '../http/tokens.js';
import { decrypt, encrypt, randomToken, referralCode, sha256 } from './crypto.js';
import { newTotpSecret, verifyTotp } from './totp.js';

const adminSkips2fa = (user: User) => user.role === 'ADMIN' && config().ADMIN_2FA === 'off';

const ACCESS_TTL = '15m';
const REFRESH_MS = 30 * 86_400_000;
const ADMIN_REFRESH_MS = 12 * 3_600_000;
const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60_000;
const RESET_MINUTES = 30;
const VERIFY_HOURS = 48;
/** Stops someone from filling another person's inbox. */
const RESET_COOLDOWN_MS = 2 * 60_000;

export interface Tokens {
  accessToken: string;
  refreshToken: string;
}

const jwtKey = () => new TextEncoder().encode(config().JWT_SECRET);

@Injectable()
export class AuthService {
  // Verified when the email is unknown, so response time does not reveal accounts.
  private readonly decoyHash = hash(randomToken());

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(EMAIL) private readonly email: EmailSender,
  ) {}

  async register(input: { email: string; password: string; name: string; referralCode?: string }): Promise<Tokens> {
    if (!(await isEnabled(this.db, 'signups'))) throw new ForbiddenException('Sign-ups are paused. Please try again later.');
    const referrer = input.referralCode
      ? await this.db.user.findFirst({ where: { referralCode: input.referralCode.toUpperCase(), status: 'ACTIVE' } })
      : null;

    try {
      const user = await this.db.user.create({
        data: {
          email: input.email,
          name: input.name,
          passwordHash: await hash(input.password),
          referralCode: referralCode(),
          referredById: referrer?.id,
        },
      });
      await this.sendVerification(user.id).catch((error) => console.error('verification email not sent', error));
      return this.issue(user, false);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('This email is already registered');
      }
      throw error;
    }
  }

  /** Checks the password and the lockout. Failures are counted; success is not recorded here. */
  async verifyPassword(email: string, password: string): Promise<User> {
    const user = await this.db.user.findUnique({ where: { email } });
    const passwordOk = await verify(user?.passwordHash ?? (await this.decoyHash), password);
    const invalid = new UnauthorizedException('Wrong email or password');
    if (!user || user.status !== 'ACTIVE') throw invalid;
    if (user.lockedUntil && user.lockedUntil > new Date()) {
      throw new UnauthorizedException('Too many attempts. Try again in a few minutes.');
    }
    if (!passwordOk) {
      await this.recordFailure(user.id);
      throw invalid;
    }
    return user;
  }

  async login(email: string, password: string, totp?: string): Promise<Tokens & { totpSetupRequired: boolean }> {
    const user = await this.verifyPassword(email, password);
    const keys = await this.db.webAuthnCredential.count({ where: { userId: user.id } });

    const skip = adminSkips2fa(user);
    let mfa = false;
    if (!skip && (user.totpEnabledAt || keys > 0)) {
      if (!totp || !user.totpEnabledAt) {
        throw new UnauthorizedException({
          code: 'MFA_REQUIRED',
          message: keys > 0 ? 'Use your security key or enter your authenticator code' : 'Enter your authenticator code',
          methods: [...(user.totpEnabledAt ? ['totp'] : []), ...(keys > 0 ? ['webauthn'] : [])],
        });
      }
      await this.consumeTotp(user, totp);
      mfa = true;
    }
    await this.db.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: null } });
    return { ...(await this.issue(user, mfa)), totpSetupRequired: !skip && user.role === 'ADMIN' && !user.totpEnabledAt && keys === 0 };
  }

  /** For the other sign-in route (a security key), which has already checked the password and the key. */
  async startSession(user: User, mfa: boolean): Promise<Tokens> {
    await this.db.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: null } });
    return this.issue(user, mfa);
  }

  /** Rotates the refresh token. Presenting a used token revokes every token in its family. */
  async refresh(refreshToken: string): Promise<Tokens> {
    const expired = new UnauthorizedException('Please sign in again');
    const session = await this.db.session.findUnique({
      where: { tokenHash: sha256(refreshToken) },
      include: { user: true },
    });
    if (!session || session.revokedAt || session.expiresAt < new Date() || session.user.status !== 'ACTIVE') {
      throw expired;
    }
    const claimed = await this.db.session.updateMany({
      where: { id: session.id, rotatedAt: null },
      data: { rotatedAt: new Date() },
    });
    if (claimed.count === 0) {
      await this.revokeFamily(session.familyId);
      throw expired;
    }
    return this.issue(session.user, session.mfa, session.familyId);
  }

  async logout(refreshToken: string): Promise<void> {
    const session = await this.db.session.findUnique({ where: { tokenHash: sha256(refreshToken) } });
    if (session) await this.revokeFamily(session.familyId);
  }

  /** Emails the link that proves the address is theirs. */
  async sendVerification(userId: string): Promise<void> {
    const user = await this.db.user.findUniqueOrThrow({ where: { id: userId } });
    if (!user.email || user.emailVerifiedAt) return;
    if (this.email.mode === 'off') throw new ServiceUnavailableException('Email is not available yet');
    const recent = await this.db.emailVerification.findFirst({
      where: { userId, createdAt: { gt: new Date(Date.now() - RESET_COOLDOWN_MS) } },
    });
    if (recent) throw new HttpException('We sent a link a moment ago. Wait two minutes before asking again.', 429);

    const token = randomToken();
    const tokenHash = sha256(token);
    await this.db.emailVerification.create({
      data: { tokenHash, userId, email: user.email, expiresAt: new Date(Date.now() + VERIFY_HOURS * 3_600_000) },
    });
    try {
      await this.email.send({ to: user.email, ...verifyEmail(token, VERIFY_HOURS) });
    } catch (error) {
      await this.db.emailVerification.delete({ where: { tokenHash } });
      throw error;
    }
  }

  /** Opening the link twice is fine. The link works from any device, signed in or not. */
  async verifyEmail(token: string): Promise<void> {
    const invalid = new BadRequestException('This link has expired. Sign in and ask for a new one.');
    const tokenHash = sha256(token);
    const find = () => this.db.emailVerification.findUnique({ where: { tokenHash }, include: { user: true } });

    const row = await find();
    if (!row || row.user.email !== row.email) throw invalid;
    const claimed = await this.db.emailVerification.updateMany({
      where: { tokenHash, usedAt: null, expiresAt: { gt: new Date() } },
      data: { usedAt: new Date() },
    });
    if (claimed.count) {
      await this.db.user.update({ where: { id: row.userId }, data: { emailVerifiedAt: new Date() } });
      return;
    }
    if (row.usedAt && (await find())?.user.emailVerifiedAt) return;
    throw invalid;
  }

  /**
   * Admins are left out on purpose: a stolen mailbox must not open the admin
   * panel. Create a new admin with `npm run create-admin` instead.
   */
  async requestPasswordReset(email: string): Promise<void> {
    if (this.email.mode === 'off') throw new ServiceUnavailableException('Password reset is not available yet');
    const user = await this.db.user.findUnique({ where: { email } });
    if (!user || user.status !== 'ACTIVE' || user.role === 'ADMIN') return;
    const recent = await this.db.passwordReset.findFirst({
      where: { userId: user.id, createdAt: { gt: new Date(Date.now() - RESET_COOLDOWN_MS) } },
    });
    if (recent) return;

    const token = randomToken();
    await this.db.passwordReset.create({
      data: { userId: user.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + RESET_MINUTES * 60_000) },
    });
    try {
      await this.email.send({ to: email, ...passwordReset(token, RESET_MINUTES) });
    } catch (error) {
      // Reporting it would reveal that the account exists. Let them ask again at once.
      console.error('password reset email not sent', error);
      await this.db.passwordReset.delete({ where: { tokenHash: sha256(token) } });
    }
  }

  async resetPassword(token: string, password: string): Promise<void> {
    const invalid = new BadRequestException('This link has expired or was already used. Ask for a new one.');
    const tokenHash = sha256(token);
    const passwordHash = await hash(password);

    await this.db.$transaction(async (tx) => {
      const claimed = await tx.passwordReset.updateMany({
        where: { tokenHash, usedAt: null, expiresAt: { gt: new Date() } },
        data: { usedAt: new Date() },
      });
      if (!claimed.count) throw invalid;
      const { user } = await tx.passwordReset.findUniqueOrThrow({ where: { tokenHash }, include: { user: true } });
      if (user.status !== 'ACTIVE' || user.role === 'ADMIN') throw invalid;

      await tx.user.update({ where: { id: user.id }, data: { passwordHash, failedLogins: 0, lockedUntil: null } });
      await tx.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.passwordReset.updateMany({ where: { userId: user.id, usedAt: null }, data: { usedAt: new Date() } });
      await tx.deviceToken.deleteMany({ where: { userId: user.id } }); // signed-out phones get no more alerts
      await queueEmail(tx, user.id, `password:${tokenHash}`, passwordChanged());
    });
  }

  async setupTotp(userId: string) {
    const user = await this.db.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.totpEnabledAt) throw new ConflictException('Two-factor authentication is already on');
    const secret = newTotpSecret();
    await this.db.user.update({ where: { id: userId }, data: { totpSecretEnc: encrypt(secret) } });
    const label = encodeURIComponent(`AI Video:${user.email}`);
    return { secret, otpauthUrl: `otpauth://totp/${label}?secret=${secret}&issuer=AI%20Video` };
  }

  async confirmTotp(userId: string, code: string): Promise<Tokens> {
    const user = await this.db.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.totpEnabledAt || !user.totpSecretEnc) throw new ConflictException('Start two-factor setup again');
    await this.consumeTotp(user, code);
    const updated = await this.db.user.update({ where: { id: userId }, data: { totpEnabledAt: new Date() } });
    // Sessions created without 2FA are no longer acceptable.
    await this.db.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
    return this.issue(updated, true);
  }

  async authenticate(accessToken: string) {
    try {
      const { payload } = await jwtVerify(accessToken, jwtKey(), { algorithms: ['HS256'] });
      const user = await this.db.user.findUnique({ where: { id: payload.sub! } });
      if (!user || user.status !== 'ACTIVE') throw new Error('inactive');
      const hasFactor = user.totpEnabledAt !== null || (await this.db.webAuthnCredential.count({ where: { userId: user.id } })) > 0;
      // Decided per request, so turning 2FA back on also covers sessions already open.
      return { id: user.id, role: user.role, mfa: adminSkips2fa(user) || (payload.mfa === true && hasFactor) };
    } catch {
      throw new UnauthorizedException('Please sign in again');
    }
  }

  private async consumeTotp(user: User, code: string): Promise<void> {
    const step = user.totpSecretEnc ? verifyTotp(decrypt(user.totpSecretEnc), code, user.totpLastStep) : null;
    // The conditional update stops two requests from spending the same code.
    const used =
      step === null
        ? 0
        : (
            await this.db.user.updateMany({
              where: { id: user.id, OR: [{ totpLastStep: null }, { totpLastStep: { lt: step } }] },
              data: { totpLastStep: step },
            })
          ).count;
    if (used === 0) {
      await this.recordFailure(user.id);
      throw new UnauthorizedException('Wrong authenticator code');
    }
  }

  private async recordFailure(userId: string): Promise<void> {
    const user = await this.db.user.update({ where: { id: userId }, data: { failedLogins: { increment: 1 } } });
    if (user.failedLogins >= MAX_FAILURES) {
      await this.db.user.update({
        where: { id: userId },
        data: { failedLogins: 0, lockedUntil: new Date(Date.now() + LOCK_MS) },
      });
    }
  }

  private revokeFamily(familyId: string) {
    return this.db.session.updateMany({ where: { familyId, revokedAt: null }, data: { revokedAt: new Date() } });
  }

  private async issue(user: User, mfa: boolean, familyId: string = randomUUID()): Promise<Tokens> {
    const refreshToken = randomToken();
    await this.db.session.create({
      data: {
        userId: user.id,
        familyId,
        mfa,
        tokenHash: sha256(refreshToken),
        expiresAt: new Date(Date.now() + (user.role === 'ADMIN' ? ADMIN_REFRESH_MS : REFRESH_MS)),
      },
    });
    const accessToken = await new SignJWT({ mfa })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(user.id)
      .setIssuedAt()
      .setExpirationTime(ACCESS_TTL)
      .sign(jwtKey());
    return { accessToken, refreshToken };
  }
}
