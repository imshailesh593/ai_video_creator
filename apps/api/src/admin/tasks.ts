import type { Db } from '../db.js';

/** The longest gap, in minutes, that is normal between runs of each scheduled job. */
export const EXPECTED_TASKS = {
  'email-sync': 5,
  'payout-sync': 30,
  'billing-sync': 120,
  sweep: 30,
  cleanup: 26 * 60,
} as const;
export type TaskName = keyof typeof EXPECTED_TASKS;

/** Runs a scheduled job and notes when it ran and whether it worked. A failure still fails the job. */
export async function recordTask<T>(db: Db, name: TaskName, work: () => Promise<T>): Promise<T> {
  const note = (data: { lastOkAt?: Date; lastError: string | null }) =>
    db.taskRun
      .upsert({
        where: { name },
        create: { name, lastRunAt: new Date(), ...data },
        update: { lastRunAt: new Date(), ...data },
      })
      .catch((error) => console.error(`could not record ${name}`, error));
  try {
    const result = await work();
    await note({ lastOkAt: new Date(), lastError: null });
    return result;
  } catch (error) {
    await note({ lastError: String((error as Error).message ?? error).slice(0, 300) });
    throw error;
  }
}
