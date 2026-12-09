import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { config } from '../config.js';
import type { Db } from '../db.js';
import { DB } from '../http/tokens.js';
import { AuthService, type Tokens } from './auth.service.js';

const CHALLENGE_MINUTES = 5;
const MAX_KEYS = 5;
const RP_NAME = 'AI Video admin';

/** Where the keys are valid: the admin panel's own address. */
const relyingParty = () => {
  const url = new URL(config().ADMIN_URL);
  return { id: url.hostname, origin: url.origin };
};

/** Hardware security keys (and passkeys) as an admin's second factor, next to the authenticator app. */
@Injectable()
export class WebAuthnService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}

  private async newChallenge(userId: string, purpose: 'register' | 'login', challenge: string) {
    await this.db.webAuthnChallenge.deleteMany({ where: { expiresAt: { lt: new Date() } } });
    const { id } = await this.db.webAuthnChallenge.create({
      data: { userId, purpose, challenge, expiresAt: new Date(Date.now() + CHALLENGE_MINUTES * 60_000) },
    });
    return id;
  }

  /** Each challenge can be spent once. */
  private async spendChallenge(challengeId: string, userId: string | null, purpose: 'register' | 'login') {
    const found = await this.db.webAuthnChallenge.findUnique({ where: { id: challengeId } });
    if (!found || found.purpose !== purpose || (userId && found.userId !== userId)) {
      throw new UnauthorizedException('That request has expired. Try again.');
    }
    const spent = await this.db.webAuthnChallenge.deleteMany({ where: { id: challengeId, expiresAt: { gt: new Date() } } });
    if (!spent.count) throw new UnauthorizedException('That request has expired. Try again.');
    return found;
  }

  /** Step 1 of adding a key. Allowed once 2FA is already proven, or when the admin has no second factor yet. */
  async registrationOptions(principal: { id: string; role: string; mfa: boolean }) {
    if (principal.role !== 'ADMIN') throw new ForbiddenException('Only admins use security keys');
    const user = await this.db.user.findUniqueOrThrow({ where: { id: principal.id }, include: { webauthnCredentials: true } });
    if ((user.totpEnabledAt || user.webauthnCredentials.length > 0) && !principal.mfa) {
      throw new ForbiddenException('Sign in with your second factor first');
    }
    if (user.webauthnCredentials.length >= MAX_KEYS) throw new ConflictException(`You can register at most ${MAX_KEYS} keys`);

    const rp = relyingParty();
    const options = await generateRegistrationOptions({
      rpName: RP_NAME,
      rpID: rp.id,
      userName: user.email ?? user.id,
      userID: new TextEncoder().encode(user.id),
      attestationType: 'none',
      excludeCredentials: user.webauthnCredentials.map((c) => ({ id: c.id, transports: c.transports as never })),
      authenticatorSelection: { residentKey: 'discouraged', userVerification: 'preferred' },
    });
    return { challengeId: await this.newChallenge(user.id, 'register', options.challenge), options };
  }

  /** Step 2. A key added while the admin had no 2FA completes their sign-in, like confirming an authenticator app. */
  async registrationVerify(
    principal: { id: string; mfa: boolean },
    input: { challengeId: string; response: RegistrationResponseJSON; name: string },
  ): Promise<Tokens | { ok: true }> {
    const challenge = await this.spendChallenge(input.challengeId, principal.id, 'register');
    const rp = relyingParty();
    let verified;
    try {
      verified = await verifyRegistrationResponse({
        response: input.response,
        expectedChallenge: challenge.challenge,
        expectedOrigin: rp.origin,
        expectedRPID: rp.id,
        requireUserVerification: false,
      });
    } catch (error) {
      throw new BadRequestException(`The key could not be added: ${(error as Error).message}`);
    }
    if (!verified.verified) throw new BadRequestException('The key could not be added');
    const { credential } = verified.registrationInfo;

    const user = await this.db.user.findUniqueOrThrow({ where: { id: principal.id } });
    await this.db.webAuthnCredential.create({
      data: {
        id: credential.id,
        userId: user.id,
        publicKey: Buffer.from(credential.publicKey),
        counter: credential.counter,
        transports: input.response.response.transports ?? [],
        name: input.name,
      },
    });
    if (principal.mfa) return { ok: true };
    // Sessions made without 2FA are no longer acceptable.
    await this.db.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
    return this.auth.startSession(user, true);
  }

  /** Step 1 of signing in with a key: the password must be right first. */
  async loginOptions(email: string, password: string) {
    const user = await this.auth.verifyPassword(email, password);
    const keys = await this.db.webAuthnCredential.findMany({ where: { userId: user.id } });
    if (keys.length === 0) throw new UnauthorizedException('No security key is registered for this account');
    const options = await generateAuthenticationOptions({
      rpID: relyingParty().id,
      allowCredentials: keys.map((c) => ({ id: c.id, transports: c.transports as never })),
      userVerification: 'preferred',
    });
    return { challengeId: await this.newChallenge(user.id, 'login', options.challenge), options };
  }

  /** Step 2: the key signs the challenge. */
  async loginVerify(input: { challengeId: string; response: AuthenticationResponseJSON }): Promise<Tokens> {
    const challenge = await this.spendChallenge(input.challengeId, null, 'login');
    const key = await this.db.webAuthnCredential.findFirst({ where: { id: input.response.id, userId: challenge.userId } });
    const invalid = new UnauthorizedException('That security key was not accepted');
    if (!key) throw invalid;

    const rp = relyingParty();
    let verified;
    try {
      verified = await verifyAuthenticationResponse({
        response: input.response,
        expectedChallenge: challenge.challenge,
        expectedOrigin: rp.origin,
        expectedRPID: rp.id,
        credential: { id: key.id, publicKey: new Uint8Array(key.publicKey), counter: key.counter, transports: key.transports as never },
        requireUserVerification: false,
      });
    } catch {
      throw invalid;
    }
    if (!verified.verified) throw invalid;

    // A counter that goes backwards means a cloned key; the library refuses it above. Keep the new value.
    await this.db.webAuthnCredential.update({
      where: { id: key.id },
      data: { counter: verified.authenticationInfo.newCounter, lastUsedAt: new Date() },
    });
    const user = await this.db.user.findUniqueOrThrow({ where: { id: key.userId } });
    if (user.status !== 'ACTIVE') throw invalid;
    return this.auth.startSession(user, true);
  }

  async list(userId: string) {
    const [user, keys] = await Promise.all([
      this.db.user.findUniqueOrThrow({ where: { id: userId } }),
      this.db.webAuthnCredential.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } }),
    ]);
    return {
      authenticatorApp: user.totpEnabledAt !== null,
      keys: keys.map((k) => ({ id: k.id, name: k.name, createdAt: k.createdAt, lastUsedAt: k.lastUsedAt })),
    };
  }

  /** The last second factor cannot be removed, or the admin could not sign in again. */
  async remove(userId: string, keyId: string) {
    const user = await this.db.user.findUniqueOrThrow({ where: { id: userId } });
    const keys = await this.db.webAuthnCredential.findMany({ where: { userId } });
    if (!keys.some((k) => k.id === keyId)) throw new BadRequestException('Unknown key');
    if (!user.totpEnabledAt && keys.length === 1) {
      throw new ConflictException('This is your only second factor. Add another key or an authenticator app first.');
    }
    await this.db.webAuthnCredential.delete({ where: { id: keyId } });
  }
}
