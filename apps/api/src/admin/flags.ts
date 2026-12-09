import type { Db } from '../db.js';

/** Every switch the admin panel can flip. Each one is enforced where the action happens. */
export const FLAGS = {
  signups: { default: true, label: 'New sign-ups', help: 'Off: nobody can create an account. Existing customers are not affected.' },
  checkout: { default: true, label: 'New subscriptions', help: 'Off: customers cannot start a new subscription. Existing ones keep working.' },
  referralPayouts: { default: true, label: 'Referral payout requests', help: 'Off: customers cannot request a payout. Requests already made are still processed.' },
} as const;

export type FlagKey = keyof typeof FLAGS;
export const flagKeys = Object.keys(FLAGS) as FlagKey[];

export async function flagStates(db: Db): Promise<Record<FlagKey, boolean>> {
  const stored = await db.featureFlag.findMany({ where: { key: { in: flagKeys } } });
  return Object.fromEntries(
    flagKeys.map((key) => [key, stored.find((f) => f.key === key)?.enabled ?? FLAGS[key].default]),
  ) as Record<FlagKey, boolean>;
}

export async function isEnabled(db: Pick<Db, 'featureFlag'>, key: FlagKey): Promise<boolean> {
  return (await db.featureFlag.findUnique({ where: { key } }))?.enabled ?? FLAGS[key].default;
}

export const setFlag = (db: Db, key: FlagKey, enabled: boolean) =>
  db.featureFlag.upsert({ where: { key }, create: { key, enabled }, update: { enabled } });
