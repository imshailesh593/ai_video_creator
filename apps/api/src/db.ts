import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, type Prisma } from './generated/prisma/client.js';

export type Db = PrismaClient;
export type Tx = Prisma.TransactionClient;

export function createDb(url = process.env.DATABASE_URL): Db {
  if (!url) throw new Error('DATABASE_URL is not set');
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
}

/**
 * Runs `work` while holding a row lock on the user. Every operation that moves
 * a user's credits or money goes through here, so they never interleave.
 */
export function withUserLock<T>(db: Db, userId: string, work: (tx: Tx) => Promise<T>): Promise<T> {
  return db.$transaction(
    async (tx) => {
      const rows = await tx.$queryRaw<unknown[]>`SELECT 1 FROM "User" WHERE id = ${userId}::uuid FOR UPDATE`;
      if (rows.length === 0) throw new Error(`User ${userId} not found`);
      return work(tx);
    },
    { maxWait: 10_000, timeout: 15_000 },
  );
}
