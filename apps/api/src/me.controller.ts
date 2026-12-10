import {
  Body, ConflictException, Controller, Delete, Get, HttpCode, Inject, Post, Put, ServiceUnavailableException, UseGuards,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { encrypt, keyedHash } from './auth/crypto.js';
import { withUserLock, type Db, type Tx } from './db.js';
import { Prisma } from './generated/prisma/client.js';
import { AuthGuard, CurrentUser, type Principal } from './http/guards.js';
import { DB, PAYOUT_GATEWAY } from './http/tokens.js';
import { Zod } from './http/validation.js';
import { PayoutError } from './payouts/errors.js';
import { beneficiaryName, type PayoutGateway } from './payouts/gateway.js';
import { requestPayout } from './payouts/payouts.js';
import { removeDevice, saveDevice } from './push/push.js';
import { earningsSummary } from './referrals/commissions.js';

const deviceBody = z.object({ token: z.string().min(20).max(4096), platform: z.enum(['android', 'ios']).default('android') });

const profileBody = z.object({
  legalName: z.string().trim().min(2).max(100).regex(/^[A-Za-z][A-Za-z .']*$/, 'Enter the name in English letters, as on your PAN'),
  pan: z.string().trim().toUpperCase().regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/, 'Enter a valid PAN'),
  upiId: z.string().trim().regex(/^[\w.-]{2,256}@[a-zA-Z]{2,64}$/, 'Enter a valid UPI ID'),
});

@Controller()
@UseGuards(AuthGuard)
export class MeController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(PAYOUT_GATEWAY) private readonly gateway: PayoutGateway,
  ) {}

  @Get('me')
  async me(@CurrentUser() { id }: Principal) {
    const user = await this.db.user.findUniqueOrThrow({ where: { id }, include: { wallet: true } });
    return {
      id, name: user.name, email: user.email, role: user.role, credits: user.wallet?.balance ?? 0,
      emailVerified: user.emailVerifiedAt !== null,
    };
  }

  /** The app calls this after sign-in and whenever Firebase gives it a new token. */
  @Put('me/devices')
  @HttpCode(204)
  addDevice(@CurrentUser() { id }: Principal, @Body(new Zod(deviceBody)) body: z.infer<typeof deviceBody>) {
    return saveDevice(this.db, id, body.token, body.platform);
  }

  /** The app calls this before signing out. */
  @Delete('me/devices')
  @HttpCode(204)
  dropDevice(@CurrentUser() { id }: Principal, @Body(new Zod(deviceBody)) body: z.infer<typeof deviceBody>) {
    return removeDevice(this.db, id, body.token);
  }

  @Get('me/credits')
  credits(@CurrentUser() { id }: Principal) {
    return this.db.creditEntry.findMany({
      where: { userId: id },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: { id: true, delta: true, reason: true, createdAt: true },
    });
  }

  @Get('referrals')
  async referrals(@CurrentUser() { id }: Principal) {
    const [user, config, summary] = await Promise.all([
      this.db.user.findUniqueOrThrow({
        where: { id },
        include: { payoutProfile: true, _count: { select: { referrals: true } } },
      }),
      this.db.referralConfig.findUnique({ where: { id: 1 } }),
      earningsSummary(this.db, id),
    ]);
    const profile = user.payoutProfile;
    return {
      code: user.referralCode,
      referredCount: user._count.referrals,
      summary,
      program: {
        enabled: config?.enabled ?? false,
        commissionBps: config?.commissionBps ?? 0,
        holdDays: config?.holdDays ?? 0,
        minPayoutPaise: config?.minPayoutPaise ?? 0,
      },
      payoutProfile: profile && {
        legalName: profile.legalName,
        panLast4: profile.panLast4,
        accountMasked: profile.accountMasked,
        verified: profile.verifiedAt !== null,
      },
    };
  }

  /** The UPI id goes to Cashfree; we keep only its reference and a masked copy. */
  @Put('referrals/payout-profile')
  async saveProfile(@CurrentUser() { id }: Principal, @Body(new Zod(profileBody)) body: z.infer<typeof profileBody>) {
    const [handle, bank] = body.upiId.split('@') as [string, string];
    const data = {
      legalName: body.legalName,
      panEncrypted: encrypt(body.pan),
      panHash: keyedHash(body.pan),
      panLast4: body.pan.slice(-4),
      accountMasked: `${handle.slice(0, 2)}***@${bank}`,
      cashfreeBeneficiaryId: `b_${randomUUID().replaceAll('-', '')}`,
      verifiedAt: null,
    };
    // Check our own rules before sending anything to Cashfree, and again when saving.
    await this.assertCanChange(this.db, id, data.panHash);
    try {
      await this.gateway.addBeneficiary({ id: data.cashfreeBeneficiaryId, name: beneficiaryName(body.legalName), vpa: body.upiId });
    } catch (error) {
      if (error instanceof PayoutError) throw error;
      console.error('beneficiary registration failed', error);
      throw new ServiceUnavailableException('Could not register your details with the bank. Please try again.');
    }

    let replaced: string | undefined;
    try {
      await withUserLock(this.db, id, async (tx) => {
        replaced = (await this.assertCanChange(tx, id, data.panHash))?.cashfreeBeneficiaryId;
        await tx.payoutProfile.upsert({ where: { userId: id }, create: { userId: id, ...data }, update: data });
      });
    } catch (error) {
      await this.forget(data.cashfreeBeneficiaryId);
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('This PAN is already used on another account');
      }
      throw error;
    }
    if (replaced) await this.forget(replaced);
    return { saved: true };
  }

  private async assertCanChange(db: Db | Tx, userId: string, panHash: string) {
    const open = await db.payout.count({ where: { userId, status: { in: ['REQUESTED', 'APPROVED', 'PROCESSING'] } } });
    if (open) throw new ConflictException('Details cannot change while a payout is in progress');
    if (await db.payoutProfile.count({ where: { panHash, userId: { not: userId } } })) {
      throw new ConflictException('This PAN is already used on another account');
    }
    const existing = await db.payoutProfile.findUnique({ where: { userId } });
    // TDS is tracked per PAN, so it is fixed once money has been released.
    if (existing && existing.panHash !== panHash && (await db.payout.count({ where: { userId, taxYear: { not: null } } }))) {
      throw new ConflictException('Contact support to change your PAN');
    }
    return existing;
  }

  private forget(beneficiaryId: string) {
    return this.gateway.removeBeneficiary(beneficiaryId).catch((error) => console.error('beneficiary not removed', error));
  }

  @Get('payouts')
  payouts(@CurrentUser() { id }: Principal) {
    return this.db.payout.findMany({
      where: { userId: id },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: {
        id: true, status: true, grossPaise: true, tdsPaise: true, netPaise: true,
        bankReference: true, failureReason: true, createdAt: true, paidAt: true,
      },
    });
  }

  @Post('payouts')
  async request(@CurrentUser() { id }: Principal) {
    const payout = await requestPayout(this.db, id);
    return { id: payout.id, status: payout.status, grossPaise: payout.grossPaise };
  }
}
