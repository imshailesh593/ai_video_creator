# Decisions and open items

## Decided (December 2026)

| Topic | Decision | Differs from SOW? |
| --- | --- | --- |
| Referral depth | One level only | SOW says "multi-tier" — needs a written change |
| Hosting | Option B, Google Cloud serverless | No (client's choice of two) |
| Web framework | Next.js 16 | SOW says 15, which is at or near end of support |

## Money rules as built

- Amounts are integer paise. Commission is calculated on the amount before GST.
- Commission is held for the refund window, then becomes withdrawable.
- A refund adds a negative entry; if already paid out, it is recovered from later earnings.
- One open payout per user. TDS is calculated at admin approval.
- A 2FA admin's approval sends the money through Cashfree Payouts to the referrer's UPI ID. Nobody marks payouts paid by hand.
- A payout is "processing" before Cashfree is called and always uses the same transfer id. It becomes paid or failed only on Cashfree's answer; silence keeps the money reserved.
- If Cashfree has no record after ten minutes, an admin chooses to send again or cancel. Nothing is resent or cancelled automatically.
- Paid means `SUCCESS` with `COMPLETED`. Bank returns are watched for 30 days and put the amount back in the balance.
- Cashfree only checks the format of a UPI ID. Admins still verify PAN and name before the first payout.
- The programme is **off** with a 0% rate until an admin sets it.

## Billing as built

- Monthly plans through Cashfree Subscriptions, UPI Autopay or card. eNACH is not offered because it cannot collect money when the mandate is approved.
- The first month is charged when the customer approves the mandate; Cashfree charges each later month.
- Prices include GST and are capped at ₹15,000, above which UPI asks for a PIN on every debit.
- A webhook only prompts the API to ask Cashfree what happened. An hourly sweep does the same, because subscription webhooks cannot be resent.
- Each payment gives the plan's credits, a numbered PDF invoice and the referrer's commission, once.
- Unused credits **roll over**. Cancelling keeps the plan until the paid month ends. There is no plan switching: cancel, then subscribe again.
- Refunds are started by an admin. They take back credits in proportion (never below zero), issue a credit note and reverse commission. A full refund of the current month ends the plan's limits at once.
- Without a plan, a customer with credits (granted by an admin) can still make videos under the global daily limit.
- With no GSTIN in the settings, invoices show no tax.
- `PAYMENTS=fake` (the default) simulates payments for development and is refused in production.

## Email as built

- Sent through the client's webmail over SMTP, as the revised SOW says (INR 0 extra). **Not yet tried with a real mailbox.** Webmail usually has a daily sending limit; ask the host for it.
- Password reset links work once, for 30 minutes, and sign every device out. A new one can be asked for after 2 minutes.
- Admin accounts cannot reset by email, so a stolen mailbox cannot open the admin panel. Create a new admin instead.
- A new account is sent a confirmation link (48 hours). Unconfirmed users can pay and make videos, but cannot request a referral payout.
- Customers are emailed about payments and refunds, videos ready or failed, payout results and password changes.
- These are saved with the event and sent by a job, retried 5 times and dropped after two days. A repeat is possible if the process dies mid-send.

## Data layer (Firestore)

- The API still talks to the database through Prisma-shaped calls, but `src/firestore/` runs them on Firestore. Prisma is kept only for the generated types and `schema.prisma`; `npm run db:generate` also rebuilds `src/firestore/model.ts` from it.
- Writes inside a transaction are held and applied together at the end. Unique fields are enforced with `_unique/<key>` documents, and per-user and per-quota locks are `_locks/<name>` documents.
- Equality, `in` and one range filter run in Firestore. Everything else (not, OR, contains, relation filters) is filtered in memory, so admin searches and counts read the whole collection. Fine at small scale, not at large.
- `npm test` (79 tests) runs against the Firestore emulator and then writes `apps/api/firestore.indexes.json`. The emulator does not check indexes, so deploy that file with `firebase deploy --only firestore:indexes` before first use.
- **Not yet proved on real Firestore:** two admins or a double click at the same moment, the roughly 1 write per second limit on one document (the invoice counter and user lock documents), and the free-tier quotas. Test these on a real project before launch.
- Not built: daily encrypted backups to a private bucket.

## Revised SOW (received 9 December 2026): what changes

Read against what is built. Items marked **decide** need the client or you before work starts.

| Revised SOW says | Built today | Work |
| --- | --- | --- |
| No Cloud SQL, Supabase or Neon; Firestore instead | **Done (branch `firestore-migration`).** See "Data layer" below | Run the real-Firestore checks below before launch |
| No 360p preview; script check, then 720p directly | 360p draft, approve, then 720p or 1080p | Change the render flow, credit rates and screens |
| Two video models: Veo 3.1 Lite (8 s clips) and Gemini Omni 1.2 Flash (15 s clips), chosen by admin routing | Gemini Omni only | Add Veo to the AI service, a model setting per video, and an admin routing control |
| Videos of 15-30 s (20 s default), up to 60 s | 30-60 s | Change limits and defaults |
| Google Cloud TTS voiceover (24-word default) | Voice comes from the video model | Add TTS and mix the audio |
| Marathi overlays in Noto Sans Devanagari or Mukta; 9:16 end-card | FFmpeg text overlay, font and Devanagari shaping unchecked | Check shaping first; add end-card |
| 30-day auto-delete of raw clips; daily encrypted backups to private R2 | Neither | Build both |
| Stitching on Cloud Run Jobs | Stitching inside the AI service | Deployment work |
| Client webmail, not a paid email API | Done (SMTP) | None |
| Zero OTP, email and password only | Same | None, and mobile OTP is dropped from the list |
| Admin: feature flags, site settings, MRR and accounting, system health, hardware-key 2FA | Users, plans, credits, payments, payouts, pipeline settings, audit log | Add what is missing |
| Native Kotlin Android app; FCM push alerts | Not built | Separate project; needs Android Studio |
| **"Multi-tier" affiliate referrals** | One level, as you chose | **decide.** Still needs a written change, or the SOW needs correcting |
| Double-entry credit ledger | Append-only signed ledger | Confirm that is enough |
| Next.js 15 | Next.js 16 | Needs a written change |
| Source code handed to the client's GitHub | One local repository | Needs a repository |

## Needs confirmation

**Chartered accountant**
- Invoice format, SAC code (default 998314), GST-inclusive pricing, number series, and whether e-invoicing applies.
- TDS on commission: defaults are 2% above ₹20,000 per tax year (now section 393(1), Income-tax Act 2025, replacing 194H).
- The law may require deduction when commission is *credited*, if that is earlier than payment. The code deducts at payout approval.
- Treatment of TDS when a bank returns a paid transfer, and rounding to whole rupees.

**Lawyer**
- Referral programme under the Consumer Protection (Direct Selling) Rules, 2021.

**Client**
- Whether Cashfree Payouts is enabled on the account, with its sandbox keys and public key; who keeps the payout balance topped up.
- Whether approval should stay manual (recommended) and whether bank account transfers are needed besides UPI.
- Plans: prices, monthly credits, daily limits, credit cost per resolution.
- Whether unused credits should expire each month.
- Cashfree sandbox keys, with Subscriptions enabled on the account.
- Registered business name, address and GSTIN for invoices.
- Webmail SMTP details (host, port, mailbox and password) and its daily sending limit.
- Commission rate, hold period, minimum withdrawal.

## Video pipeline as built

- The API owns state, credits and the queue; the Python service only writes scripts, generates clips and stitches.
- One queue step = one clip (or the stitch). Duplicate deliveries do not generate or charge twice.
- Credits are charged when a render starts and returned if it fails or is blocked. Google may still bill the platform owner for those calls.
- Temporary errors are tried 3 times; Google quota errors wait and do not count.
- Clips are up to 15 s (30 s video = 2 clips). Scenes are joined with a short fade; on-screen text is drawn by FFmpeg, not by the model.
- Default credit rates (1 / 3 / 5 per second for 360p / 720p / 1080p) are placeholders, editable in the admin panel.
- Stitching runs in the Python service on Cloud Run, not in separate Cloud Run Jobs as the SOW describes. It needs a request timeout of 30 minutes.

## Technical risks to test early

- **Gemini has not been called yet.** The integration follows the documentation and SDK 3.8. With a key, run `python -m app.check_gemini` in `services/ai` first.
- **Gemini quota.** Tier 1 is 40 generations per day. A 30 s video with two previews and one final uses 6, so about 6 finished videos per day. Tier 2 (200) gives about 33; 500 per month needs about 17.
- **Draft vs final.** No upscale is documented, so the HD render is a new generation and can differ from the approved preview. The customer screen says so. Editing from the draft (`previous_interaction_id`, stored per clip) could be tried.
- **Marathi voiceover** quality from the video model is untested. External text-to-speech is the fallback.
- **1080p** is upscaled by Google, per their documentation.
- **Cashfree has not been called yet.** Test these first with sandbox keys, as the documentation does not settle them:
  charging the full first month as the authorisation amount; payment amounts being in rupees; the payment id of automatic renewals (used for refunds); webhook payload shapes and signature.

- **Cashfree Payouts has not been called yet.** Test first: the request signature, the `transfer_id_not_found` and duplicate-id replies, whether UPI transfers reach `COMPLETED`, and webhook delivery. The sandbox accepts `success@upi` and `failure@upi`.

## Not built yet

- Payouts to bank accounts (UPI only), and TDS certificates / quarterly return export
- Push alerts (Firebase), 2FA recovery codes, hardware-key 2FA
- Changing plan in one step, and attaching invoice PDFs to emails
- Android app (native Kotlin per the revised SOW; Android Studio is not installed on the development machine)
- Google Cloud deployment, backups, Cloudflare WAF; check client IP forwarding for rate limits behind the proxies
- Cloud Tasks and R2 code is written but has not run against real accounts
- Cleanup rules for old videos and unused uploads in storage
