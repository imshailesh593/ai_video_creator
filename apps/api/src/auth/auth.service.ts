import { ConflictException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { hash, verify } from 'argon2';
import { SignJWT, jwtVerify } from 'jose';
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import type { Db } from '../db.js';
import { Prisma, type User } from '../generated/prisma/client.js';
import { DB } from '../http/tokens.js';
import { decrypt, encrypt, randomToken, referralCode, sha256 } from './crypto.js';
import { newTotpSecret, verifyTotp } from './totp.js';

const ACCESS_TTL = '15m';
const REFRESH_MS = 30 * 86_400_000;
const ADMIN_REFRESH_MS = 12 * 3_600_000;
const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60_000;

export interface Tokens {
  accessToken: string;
  refreshToken: string;
}

const jwtKey = () => new TextEncoder().encode(config().JWT_SECRET);

@Injectable()
export class AuthService {
  // Verified when the email is unknown, so response time does not reveal accounts.
  private readonly decoyHash = hash(randomToken());

  constructor(@Inject(DB) private readonly db: Db) {}

  async register(input: { email: string; password: string; name: string; referralCode?: string }): Promise<Tokens> {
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
      return this.issue(user, false);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('This email is already registered');
      }
      throw error;
    }
  }

  async login(email: string, password: string, totp?: string): Promise<Tokens & { totpSetupRequired: boolean }> {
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

    let mfa = false;
    if (user.totpEnabledAt) {
      if (!totp) throw new UnauthorizedException({ code: 'TOTP_REQUIRED', message: 'Enter your authenticator code' });
      await this.consumeTotp(user, totp);
      mfa = true;
    }
    await this.db.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: null } });
    return { ...(await this.issue(user, mfa)), totpSetupRequired: user.role === 'ADMIN' && !user.totpEnabledAt };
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
      return { id: user.id, role: user.role, mfa: payload.mfa === true && user.totpEnabledAt !== null };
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
