# Smart Treasury

Plaid-powered personal finance manager that treats your money like a corporate treasury: emergency reserve, bills, debt paydown, then yield. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

**European banks (bunq, Revolut, ...)** connect through Enable Banking: see [docs/EU_BANKS.md](docs/EU_BANKS.md). Plaid is optional.

Foreign-currency transactions are converted into one reporting currency (EUR by default): see [docs/CURRENCY.md](docs/CURRENCY.md).

Keeping your connections safe across updates, logins and restarts: see [docs/RUNNING.md](docs/RUNNING.md).

Status: scaffold. The API typechecks, migrates, runs, and the web app builds. Plaid calls (Link, exchange, sync, webhooks) have **not** yet been tested against Plaid: this is the first thing to do with your sandbox keys.

## Run the sandbox test on your own computer

Needs Node 20+ and Postgres 15+ (or Docker: `docker run -d --name st-pg -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:16`).

1. **Keys.** In the Plaid dashboard, copy your **Sandbox** `client_id` and `secret` (Developers → Keys). Keep them in `.env` only, never in chat or git.
2. **Config.** `npm install`, then `npm run setup`. It creates `.env` with generated `TOKEN_ENC_KEYS` and `JWT_SECRET` and a placeholder `PLAID_WEBHOOK_URL`. Open `.env` and fill in `PLAID_CLIENT_ID` and `PLAID_SECRET` (sandbox). If you are not using the Docker command above, also check `DATABASE_URL`. The API reads `.env` from the repo root by itself; you do not need to `source` it.
3. **Migrate.** `npm run migrate`.
4. **Login token.** `npm -w apps/api run devtoken -- you@example.com --days 90` prints a JWT (always the same email) (it also creates your user and bank-link consent). Or `npm -w apps/api run seed` fills a demo user with sandbox transactions and prints a JWT.
5. **Start.** `npm run dev:api` and, in another terminal, `npm run dev:web`. Open http://localhost:5173, open the browser console, and run `localStorage.st_token = "<the JWT>"`, then reload.
6. **Connect a bank.** Click "Connect a bank". In Plaid Link pick any bank and sign in with `user_good` / `pass_good` (MFA code `1234` if asked). Accounts and the spending summary should appear after the first sync.
7. **Webhooks (optional).** Expose the API with a tunnel (for example `cloudflared tunnel --url http://localhost:8080` or ngrok), set `PLAID_WEBHOOK_URL=https://<tunnel>/webhooks/plaid`, restart the API, and link a new bank. You can also trigger one with Plaid's `/sandbox/item/fire_webhook`.
8. **Test re-authentication.** Call Plaid's `/sandbox/item/reset_login` for the item; the next sync marks it `needs_reauth` and the dashboard offers "Reconnect bank".

Report anything that fails (paste the error code, not your keys).

## Automated sandbox check
With the API running and the DB migrated, `npm -w apps/api run e2e` walks the whole path against Plaid sandbox: link token, exchange, encrypted storage, sync (and idempotent re-sync), spending/recurring/forecast reads, forced re-auth (`needs_reauth` + alert), unlink, and audit trail. It refuses to run unless `PLAID_ENV=sandbox` and cleans up its test user. Webhook delivery needs a public URL, so test that separately with a tunnel (step 7 above).

### Running the check in the Claude cloud environment
The app sends `PLAID-CLIENT-ID` and `PLAID-SECRET` as request headers, so it works with the environment's network-secret proxy: allow `sandbox.plaid.com`, store the real secret as a network secret for that host (header `PLAID-SECRET`), and set `PLAID_CLIENT_ID` as an environment variable. Locally in that session set `PLAID_SECRET=placeholder`; the proxy swaps in the real value after the request leaves the VM. Then: start Postgres, `npm run migrate`, `npm run dev:api` in the background, and `npm -w apps/api run e2e`. Environment variables added after a session starts may not reach it, so start a fresh session if `PLAID_CLIENT_ID` is missing.

## Spending view (phase 1, priority #1)
`GET /api/spending/overview?days=7|30|90` feeds the dashboard: totals vs the previous period, category split, daily trend, top merchants, biggest purchases. Click a category to drill into its transactions (`GET /api/transactions?category=&days=`).
To see it on Plaid sandbox test data: `npm -w apps/api run seed [email]` links a sandbox bank, syncs, and prints a login JWT to paste into `localStorage.st_token`.

<!-- Autopilot smoke test: PRs from this repo are reviewed and auto-merged by Claude once CI passes. -->
