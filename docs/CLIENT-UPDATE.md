# AI Marketing Video Platform: progress update

**For:** Mr. Prasad Karpe
**From:** Maveric InfoTech
**Date:** 10 December 2026

## In short

The website, the customer area and the admin panel are built and working end to end on our test setup. A customer can sign up, write a brief, approve a script, pay for a plan, get a video and earn referral commission. An admin can run all of it. The parts that talk to outside companies (Google's video and voice services, Cashfree, Cloudflare R2, email) are built but **have only been tried with stand-ins, not with your real accounts**. To go live we need access to those accounts and a few decisions from you, listed at the end.

## What is working now

**Customers**
- Sign up and sign in with email and password. Password reset and email confirmation by email.
- Describe the business, get a script in Marathi, Hindi or English, edit it and approve it.
- Make a video of 15, 20, 25 or 30 seconds (20 by default), in 720p or 1080p, vertical or horizontal. There is no 360p preview, as the new scope says.
- Marathi voiceover (Google Cloud text-to-speech), Marathi on-screen text in Devanagari script, and a closing card with the business name, a call to action and a phone number or address.
- Subscribe to a plan with Cashfree, get a GST invoice (PDF), and get a credit note for refunds.
- Refer friends. Commission is earned when a referred friend pays, and the referrer can ask for a payout to their UPI ID. Tax (TDS) is worked out automatically.

**Admin**
- Customers, plans, manual credit changes, payments and refunds, videos in progress, and payout approval.
- Choose which video model makes new videos: Veo 3.1 Lite or Gemini Omni 1.2 Flash.
- Feature switches to pause sign-ups, new subscriptions or payout requests, and a site banner for customers.
- Monthly recurring revenue, monthly accounts and a CSV of invoices for your accountant.
- A system health page, an audit log, and sign-in protected by an authenticator app or a hardware security key.

**Behind the scenes**
- Raw video clips are deleted after 30 days. The database is backed up every day, encrypted, to a private store.
- Customers get emails for payments, finished or failed videos, payouts and password changes.
- If a video cannot be made, the customer's credits are returned automatically.

## How well it has been tested

150 automated checks cover the money rules (credits, invoices, refunds, commission, TDS), sign-in security and the video steps. We have also walked through the customer and admin screens in a real browser. All of it passes.

**Not yet tested with the real services:** Google Gemini and Veo, Google text-to-speech (especially the Marathi voice), Cashfree payments and payouts, Cloudflare R2 storage, and your webmail. Until then, a video's look and a voice's quality are unknown. We expect small fixes once real accounts are connected.

## Not built yet

- The Android app. Our side of phone notifications is ready, but nothing can receive them until the app exists, and it has not been tried with Firebase.
- The iOS app (optional in the scope).
- Running the video joining step as a separate Google Cloud job. It currently runs inside the video service, which works but is not what the scope describes.

## Differences from the scope document that need your written agreement

1. **Referrals are one level deep**, as you chose, but the scope says "multi-tier". Please confirm in writing that one level is right.
2. **Next.js 16**, not 15, for the website. It is newer and fully supported.
3. **Database:** the scope names Firestore and rules out Cloud SQL, Supabase and Neon. We built a Firestore version, then kept Postgres because it suits money records better, and it is already tested. Please tell us where you want the database to run (see below).
4. **Video length:** customers can pick up to 30 seconds. The scope also mentions "up to 60 seconds". Should customers be able to pick 45 or 60 seconds too?
5. **"Double-entry ledger":** credits and commission are kept as a permanent, never-edited list of additions and deductions. We think this meets the intent. Please confirm.

## What we need from you

| Need | Why |
| --- | --- |
| Where the database should run, and the Hostinger server details | The scope rules out the usual options, so we need your choice |
| Cashfree test keys for subscriptions and for payouts | To try real payments and payouts before going live |
| Google Gemini key, and Google Cloud access with text-to-speech turned on | To make real videos and voices |
| Cloudflare R2 storage access | To store videos and backups |
| A Firebase project (free), with access for us | To send notifications to the Android app |
| Webmail details (server, address, password, daily sending limit) | To send customer emails |
| Business name, address, GSTIN and plan prices | Needed before anyone can pay |
| Your chartered accountant's confirmation of the invoice format, the GST code and TDS rules | These figures must be right before launch; our settings are sensible defaults |
| A private code repository you own | So we can hand over the source code |

## Suggested next steps

1. You send the access and answers above.
2. We connect the real accounts, make test videos in Marathi, and listen to and watch the results together.
3. We run a test payment, a refund and a payout.
4. Your accountant checks the invoices and the monthly accounts.
5. We start the Android app, then go live.

Before launch we will also test how the system behaves with many customers at once, and practise restoring a backup, since neither can be fully tried until the real setup exists.
