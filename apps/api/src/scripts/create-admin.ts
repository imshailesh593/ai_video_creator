// Usage: ADMIN_EMAIL=... ADMIN_PASSWORD=... npm run create-admin
// 2FA is enrolled on the first sign-in to the admin panel.
import 'dotenv/config';
import { hash } from 'argon2';
import { referralCode } from '../auth/crypto.js';
import { createDb } from '../db.js';

const email = process.env.ADMIN_EMAIL?.toLowerCase();
const password = process.env.ADMIN_PASSWORD;
if (!email || !password || password.length < 12) {
  throw new Error('Set ADMIN_EMAIL and ADMIN_PASSWORD (12+ characters)');
}
const db = createDb();
if (await db.user.findUnique({ where: { email } })) throw new Error(`${email} already exists`);
await db.user.create({
  data: { email, name: 'Administrator', role: 'ADMIN', passwordHash: await hash(password), emailVerifiedAt: new Date(), referralCode: referralCode() },
});
console.log(`Admin ${email} created`);
await db.$disconnect();
