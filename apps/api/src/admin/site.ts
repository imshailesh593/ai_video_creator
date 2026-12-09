import type { Db } from '../db.js';
import { flagStates } from './flags.js';

export const siteSettings = (db: Db) => db.siteSettings.upsert({ where: { id: 1 }, create: {}, update: {} });

/** What any visitor may know: contact details, a banner, and which doors are closed. */
export async function publicSite(db: Db) {
  const [site, flags] = await Promise.all([siteSettings(db), flagStates(db)]);
  return {
    siteName: site.siteName,
    supportEmail: site.supportEmail,
    supportPhone: site.supportPhone,
    announcement: site.announcement,
    signupsOpen: flags.signups,
    checkoutOpen: flags.checkout,
  };
}
