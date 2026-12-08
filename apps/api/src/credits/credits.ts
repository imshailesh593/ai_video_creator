import { withUserLock, type Db, type Tx } from '../db.js';
import type { CreditReason } from '../generated/prisma/client.js';

export class InsufficientCredits extends Error {}

interface CreditChange {
  userId: string;
  delta: number;
  reason: CreditReason;
  idempotencyKey: string;
}

/**
 * Adds (positive) or spends (negative) credits exactly once per idempotency key.
 * Returns false when the key was already applied.
 */
export function applyCredits(db: Db, input: CreditChange): Promise<boolean> {
  return withUserLock(db, input.userId, (tx) => applyCreditsTx(tx, input));
}

/** For callers that already hold the user's lock. */
export async function applyCreditsTx(tx: Tx, input: CreditChange): Promise<boolean> {
  const { userId, delta, reason, idempotencyKey } = input;
  if (!Number.isInteger(delta) || delta === 0) throw new Error('delta must be a non-zero integer');

  const existing = await tx.creditEntry.findUnique({ where: { idempotencyKey } });
  if (existing) {
    if (existing.userId !== userId || existing.delta !== delta) {
      throw new Error(`Idempotency key ${idempotencyKey} reused with different values`);
    }
    return false;
  }

  const wallet = await tx.creditWallet.upsert({ where: { userId }, create: { userId }, update: {} });
  if (wallet.balance + delta < 0) throw new InsufficientCredits('Not enough credits');

  await tx.creditWallet.update({ where: { userId }, data: { balance: { increment: delta } } });
  await tx.creditEntry.create({ data: { userId, delta, reason, idempotencyKey } });
  return true;
}
