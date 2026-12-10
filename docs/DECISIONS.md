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

## App alerts (push) as built

- The app registers its Firebase token with `PUT /me/devices` (`{ token, platform }`) and removes it with `DELETE /me/devices` before signing out.
- Alerts go out for payments and refunds, videos ready or failed, and payout results, through the same scheduled job as email (`email-sync`). Each carries `data.screen` (`videos/<project id>`, `billing` or `referrals`) for the app to open.
- Retried 4 times and dropped after a day. A phone that removed the app is forgotten. A password reset removes all of a customer's phones.
- Set `PUSH=fcm` and `FIREBASE_PROJECT_ID`, and give the Cloud Run service account permission to send (role: Firebase Cloud Messaging API Admin). No key file is stored.

## Revised SOW (received 9 December 2026): what changes

Read against what is built. Items marked **decide** need the client or you before work starts.

| Revised SOW says | Built today | Work |
| --- | --- | --- |
| No Cloud SQL, Supabase or Neon; Firestore / Datastore instead | Postgres with Prisma, row locks, partial unique indexes | **Decided: keep the existing Postgres.** A Firestore version exists on branch `firestore-migration` (not merged). Hosting for Postgres still to be chosen, because the SOW rules out Cloud SQL, Supabase and Neon |
| No 360p preview; script check, then 720p directly | **Done.** Approve the script, then make 720p (or 1080p if the plan allows) | None |
| Two video models: Veo 3.1 Lite (8 s clips) and Gemini Omni 1.2 Flash (15 s clips), chosen by admin routing | **Built, not run with a real key.** Admin > Video settings picks the model for new scripts; each script keeps its model | Run `python -m app.check_gemini`; check the Veo model name and the 4/6/8 s lengths against Google's docs |
| Videos of 15-30 s (20 s default), up to 60 s | **Done for 15 / 20 / 25 / 30 s**, 20 s the default. Existing 45 and 60 s projects still work, but new ones cannot pick them | Confirm with the client whether "up to 60 s" is wanted as a customer option |
| Google Cloud TTS voiceover (24-word default) | **Built, not run with a real account.** The video models are told to stay silent; the voice is made in the stitch step and mixed over their sound | Enable the Text-to-Speech API, give the service account access, run `python -m app.check_gemini` and listen to the Marathi voice |
| Marathi overlays in Noto Sans Devanagari or Mukta; 9:16 end-card | **End-card done.** Overlay font and Devanagari shaping still to check on the production image | Check the font and shaping on Cloud Run |
| 30-day auto-delete of raw clips; daily encrypted backups to private R2 | **Both built.** Clip deletion is tested; the backup was restored from a real dump of the dev database. Neither has run against real R2 | Set the R2 lifecycle rule, schedule the jobs, and do a restore drill on the live system |
| Stitching on Cloud Run Jobs | Stitching inside the AI service | Deployment work |
| Client webmail, not a paid email API | Done (SMTP) | None |
| Zero OTP, email and password only | Same | None, and mobile OTP is dropped from the list |
| Admin: feature flags, site settings, MRR and accounting, system health, hardware-key 2FA | **All built.** Switches (sign-ups, new subscriptions, payout requests), site settings with a customer banner, MRR and monthly accounts with invoice CSV, a health page, and security keys beside the authenticator app | Try a real hardware key on the live admin address; have the CA check the accounting figures |
| Native Kotlin Android app; FCM push alerts | **Push: server side built, not run against Firebase. App: not built** | Create the Firebase project; install Android Studio and build the app |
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
- Clips are up to 15 s (a 20 or 30 s video = 2 clips; 15 s = 1). Scenes are joined with a short fade; on-screen text is drawn by FFmpeg, not by the model.
- Videos are made at 720p or 1080p, straight after the script is approved; there is no 360p preview. Default credit rates (3 / 5 per second for 720p / 1080p) are placeholders, editable in the admin panel. Videos made earlier as 360p previews still show in the customer's list, and a plan capped at 360p is treated as 720p.
- Stitching runs in the Python service on Cloud Run, not in separate Cloud Run Jobs as the SOW describes. It needs a request timeout of 30 minutes.

## Technical risks to test early

- **Hardware keys.** Tested with a software key and a browser's virtual key, not a physical one. Keys are tied to the admin panel's address, `ADMIN_URL` (no key works on any other address), so set it to the live admin domain before registering keys, and register at least two. Changing the domain later makes every key useless; the authenticator app still works. A key added while an admin has no second factor completes their first sign-in.
- **Health page.** Scheduled jobs are judged by when they last ran, so the scheduler (Cloud Scheduler or cron) must call each `/internal/tasks/...` endpoint; `npm run backup` records itself. In production a missing backup or a job never seen is a failure, in development only a warning.
- **Accounting.** MRR counts active subscriptions with GST taken out and assumes every plan is monthly. Months are in India time. These figures are for management, not filing; the CA should confirm them.

- **Backups and retention.** Raw clips are saved under `clips/` and finished videos under `renders/`, so one R2 rule (`npm run r2-lifecycle`) expires `clips/` after 30 days; a daily task (`POST /internal/tasks/cleanup`) also deletes them and clears the database keys. The backup (`npm run backup`) needs `pg_dump` on the machine that runs it, which a Cloud Run service image does not have by default. It encrypts with AES-256-GCM using `BACKUP_KEY`, and keeps the newest 35. **Lose the key and every backup is useless**, so store a copy away from the server. Nothing yet alerts if a backup is missed; add that to the admin system-health page. Videos finished before this change keep their clips under `renders/` and are not covered by the rule.

- **End-card.** A 3 s closing card (business name, call to action, optional phone or address, one colour chosen by the customer) is added after the last scene, on both vertical and horizontal videos, so a video is 3 s longer than the credits charged for. It is on by default and can be switched off when the video is set up. There is no logo yet: customers upload photos, not logos, so the card is text on a solid colour. Add a logo upload if the client wants one.

- **Veo has not been called yet either.** It uses a different Google call (`generate_videos`, polled) from Gemini Omni. The model name `veo-3.1-lite-generate-preview` (change with `VEO_MODEL`) and clip lengths of 4, 6 or 8 s come from search results, not Google's reference. The service asks for the next size up and trims with FFmpeg. Veo gets only the first customer photo, as a starting image.
- **Model routing.** The model is chosen when a script is written, because it sets scene lengths (a 20 s video is 2 scenes on Omni and 3 on Veo). Both models share one credit rate and one Google quota counter; give them separate ones once real prices and limits are known.

- **Gemini has not been called yet.** The integration follows the documentation and SDK 3.8. With a key, run `python -m app.check_gemini` in `services/ai` first.
- **Gemini quota.** Tier 1 is 40 generations per day. A 30 s video uses 2, so about 20 finished videos per day, if none are retried or redone. Tier 2 (200) gives about 100; 500 per month needs about 17.
- **Text-to-speech voices.** Voice names (`en-IN-Neural2-A`, `hi-IN-Neural2-A`, `mr-IN-Wavenet-A`) are from memory; change them with `TTS_VOICE_EN`, `TTS_VOICE_HI`, `TTS_VOICE_MR` after listening. The service signs in with Google's default credentials (the Cloud Run service account), not a key in `.env`.
- **Voiceover length.** The script writer aims for about 1.2 words per second (24 words in 20 s). A scene's voice starts 0.3 s in and must end before the fade; a longer one is sped up to 1.3 times, then cut. The customer's edits are refused above 1.5 words per second. A script written by the model is not checked, so it can run over.
- **Marathi voiceover** is now text-to-speech, so quality depends on the chosen Google voice, not the video model.
- **1080p** is upscaled by Google, per their documentation.
- **Cashfree has not been called yet.** Test these first with sandbox keys, as the documentation does not settle them:
  charging the full first month as the authorisation amount; payment amounts being in rupees; the payment id of automatic renewals (used for refunds); webhook payload shapes and signature.

- **Cashfree Payouts has not been called yet.** Test first: the request signature, the `transfer_id_not_found` and duplicate-id replies, whether UPI transfers reach `COMPLETED`, and webhook delivery. The sandbox accepts `success@upi` and `failure@upi`.

## Not built yet

- Payouts to bank accounts (UPI only), and TDS certificates / quarterly return export
- 2FA recovery codes
- Changing plan in one step, and attaching invoice PDFs to emails
- Android app (native Kotlin per the revised SOW; Android Studio is not installed on the development machine)
- Google Cloud deployment, Cloudflare WAF; check client IP forwarding for rate limits behind the proxies
- Security headers for the admin panel: its host must send `X-Frame-Options: DENY`, `frame-ancestors 'none'`, `nosniff` and HSTS (the website and API already send their own)
- Cloud Tasks and R2 code is written but has not run against real accounts
- Cleanup of finished videos and unused uploads in storage (raw clips are deleted after 30 days)
