# AI Marketing Video Platform

| Folder | What it is | Local address |
| --- | --- | --- |
| `apps/api` | NestJS + Prisma API | http://localhost:4000 |
| `apps/web` | Customer panel (Next.js 16) | http://localhost:3000 |
| `apps/admin` | Admin panel (Refine + Vite) | http://localhost:3001 |
| `services/ai` | Python service: scripts, clips, FFmpeg stitching | http://localhost:8000 |
| `packages/client` | Sign-in client and styles shared by both panels | |

## First run

Needs Node 22+, Docker, Python 3.12 and FFmpeg.

```sh
npm install
npm run db:up
cp apps/api/.env.example apps/api/.env   # then fill in the secrets
cp services/ai/.env.example services/ai/.env   # same AI_SERVICE_TOKEN as the API
npm run db:migrate
python -m venv services/ai/.venv
services/ai/.venv/Scripts/pip install -r services/ai/requirements-dev.txt   # Linux/macOS: .venv/bin/pip
```

Create an admin (2FA is set up at first sign-in):

```sh
cd apps/api
ADMIN_EMAIL=you@example.com ADMIN_PASSWORD='at-least-12-characters' npm run create-admin
```

Run each in its own terminal:

```sh
npm run dev -w @avp/api
npm run dev -w @avp/web
npm run dev -w @avp/admin
cd services/ai && .venv/Scripts/python -m uvicorn app.main:create_app --factory --env-file .env --port 8000
```

`AI_PROVIDER=fake` makes plain sample videos at no cost. For real videos set `AI_PROVIDER=gemini` and `GEMINI_API_KEY`.

## Payments

Locally `PAYMENTS=fake`: the billing screen has a "Simulate payment" button (the simulation is forgotten when the API restarts).
Before anyone can subscribe, an admin must fill in **Invoice details** and create a **Plan**.

For Cashfree set `PAYMENTS=cashfree-sandbox` (later `cashfree-production`), `CASHFREE_CLIENT_ID`, `CASHFREE_CLIENT_SECRET` and `WEB_URL`.
In the Cashfree dashboard add `https://<api>/webhooks/cashfree` under Developers → Webhooks → **Subscriptions**.
Schedule `POST /internal/tasks/billing-sync` hourly with the `x-task-secret` header.

## Email

In development, `EMAIL=console` (the default) prints each email, links included, in the API log.

For real delivery use the client's webmail: set `EMAIL=smtp`, `SMTP_HOST`, `SMTP_PORT` (587 or 465), `SMTP_USER`
and `SMTP_PASSWORD` in `apps/api/.env`. Set `WEB_URL` to the public web address, because links in emails use it.
`EMAIL=off` turns email, password reset and email confirmation off.

In production, schedule `POST /internal/tasks/email-sync` (header `x-task-secret`) every minute.

## Referral payouts

Locally `PAYOUTS=fake`: approving a payout "pays" it at once; a UPI ID starting `failure@` fails. `PAYOUTS=off` closes payouts.

For Cashfree set `PAYOUTS=cashfree-sandbox` (later `cashfree-production`), `CASHFREE_PAYOUT_CLIENT_ID`, `CASHFREE_PAYOUT_CLIENT_SECRET`
and `CASHFREE_PAYOUT_PUBLIC_KEY` (Payouts dashboard → Developers → Two-Factor Authentication → Public Key; Cloud Run has no fixed IP to whitelist).
Add `https://<api>/webhooks/cashfree-payouts` as a **V2** webhook in the Payouts dashboard, and schedule `POST /internal/tasks/payout-sync` every 15 minutes.

## Backups and clip retention

- `npm run backup` (in `apps/api`) dumps the database with `pg_dump`, encrypts it with `BACKUP_KEY` and stores it, keeping the newest 35.
  Locally it goes to `.backups/`; with `STORAGE=r2` it goes to the private `R2_BACKUP_BUCKET`. Run it daily from a scheduler.
- `npm run restore-backup -- <name or file> <output>` decrypts a backup. Restore it with `pg_restore --clean --if-exists --no-owner --dbname "$DATABASE_URL" <output>`. Practise this before you need it.
- Keep a copy of `BACKUP_KEY` somewhere other than the server. Without it the backups cannot be opened.
- Raw clips are deleted after 30 days: run `npm run r2-lifecycle` once for the R2 rule, and schedule `POST /internal/tasks/cleanup` daily.

## Checks

```sh
npm run typecheck
npm test          # uses a separate avp_test database
npm run build
cd services/ai && .venv/Scripts/python -m pytest
```

See [docs/DECISIONS.md](docs/DECISIONS.md) for decisions, open questions and what is not built yet.
