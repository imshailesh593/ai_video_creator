import type { Prisma, PrismaClient } from './generated/prisma/client.js';
import { createFirestoreDb } from './firestore/client.js';

// The types come from the schema; the data lives in Firestore (see firestore/engine.ts).
export type Db = PrismaClient;
export type Tx = Prisma.TransactionClient;

export function createDb(): Db {
  return createFirestoreDb() as unknown as Db;
}

/** Tests only. Empties the emulator. */
export const resetDb = (db: Db) => (db as unknown as { $reset(): Promise<void> }).$reset();

/** Waits for a named lock; held until the transaction ends. */
export const lock = (tx: Tx, name: string) => (tx as unknown as { $lock(name: string): Promise<void> }).$lock(name);

/**
 * Runs `work` while holding a lock on the user. Every operation that moves a
 * user's credits or money goes through here, so they never interleave.
 */
export function withUserLock<T>(db: Db, userId: string, work: (tx: Tx) => Promise<T>): Promise<T> {
  return db.$transaction(async (tx) => {
    await lock(tx, `user:${userId}`);
    if (!(await tx.user.findUnique({ where: { id: userId }, select: { id: true } }))) {
      throw new Error(`User ${userId} not found`);
    }
    return work(tx);
  });
}
