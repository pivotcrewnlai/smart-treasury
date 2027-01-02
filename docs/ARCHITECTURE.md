# Smart Treasury: architecture and plan

Personal finance run like a corporate treasury: **emergency reserve → bills covered → debt paydown → investing**. Plaid (US) and Enable Banking (EU, see [EU_BANKS.md](EU_BANKS.md)) are the financial data sources; ob now uses EU accounts only. v1 was **US banks, single user, web dashboard**, built so multi-user is a later expansion, not a rewrite (every table already carries `user_id`).

## 1. Product architecture

```
 Browser (Vercel, React)            Backend API (Railway/Render, Node + Fastify)          Plaid
 ┌────────────────────┐  HTTPS+JWT  ┌────────────────────────────────────────┐          ┌────────┐
 │ Dashboard          │────────────▶│ /api/link/*  token create + exchange    │─────────▶│ Link   │
 │ Plaid Link widget  │             │ /api/*       read-only data views       │          │ API    │
 └────────────────────┘             │ Sync service (cursor based)             │◀─────────│        │
                                    │ Recurring / Forecast / Alerts services  │ webhooks └────────┘
   Email (Resend) ◀─────────────────│ Notifier (email, later push/voice)      │ (signed JWT)
                                    │ Advice service (LLM, gated by consent)  │
                                    └───────────────┬────────────────────────┘
                                                    ▼
                                       Postgres (Railway or Supabase)
                                       tokens encrypted at the app layer
```

Principles: the browser never sees an `access_token`; all Plaid calls are server-side; webhooks trigger syncs; derived data (recurring, forecast, alerts) is recomputed after each sync; AI advice only ever receives aggregated, minimized data.

Priority order from ob: **(1) see where money goes → (2) forecast bills and cash flow → (3) savings and investing guidance.**

## 2. Backend and frontend structure

```
apps/api/src
  server.ts            Fastify bootstrap, security headers, log redaction
  config.ts            zod-validated env (fails fast)
  db.ts  migrate.ts    pg pool + tx helper, SQL migration runner
  lib/   crypto.ts     AES-256-GCM envelope, key rotation, AAD-bound
         auth.ts       bearer JWT -> req.userId (swap for IdP)
         plaid.ts      client + error-code helper
         audit.ts      append-only audit writes
  routes/ link.ts      /link/token, /link/exchange, DELETE /items/:id
          data.ts      accounts, transactions, spending summary, recurring, forecast, alerts
          webhooks.ts  signature verification + dispatch
  services/ sync.ts       accounts + /transactions/sync loop, error/reauth handling
            recurring.ts  /transactions/recurring/get -> recurring_streams
            forecast.ts   30-day projection
            alerts.ts     low balance, price increase, unusual transaction
apps/web/src           App.tsx (dashboard), ConnectBank.tsx (Link + update mode), api.ts
db/migrations/001_init.sql
```
Not yet built (phases below): budgets/goals routes, notifier, advice service, job scheduler.

## 3. Plaid endpoints

| Purpose | Endpoint |
|---|---|
| Start Link / re-auth (update mode) | `/link/token/create` |
| Exchange after Link | `/item/public_token/exchange` |
| Accounts, cached balances | `/accounts/get` (use `/accounts/balance/get` only for real-time checks; it is billed per call) |
| Transactions, incremental | `/transactions/sync` (cursor; handles added/modified/removed) |
| Bills, subscriptions, income | `/transactions/recurring/get` |
| Unlink | `/item/remove` |
| Item health | `/item/get` |
| Webhook auth | `/webhook_verification_key/get` |
| Later, investing readiness | `/investments/holdings/get`, `/liabilities/get` (debt APRs, minimums) |

Webhooks handled: `TRANSACTIONS: SYNC_UPDATES_AVAILABLE`, `RECURRING_TRANSACTIONS_UPDATE`; `ITEM: ERROR`, `PENDING_EXPIRATION`, `PENDING_DISCONNECT`, `USER_PERMISSION_REVOKED`, `USER_ACCOUNT_REVOKED`, `LOGIN_REPAIRED`.

## 4. Database schema

Full DDL: [`db/migrations/001_init.sql`](../db/migrations/001_init.sql). Tables: `users`, `consents`, `plaid_items` (encrypted token, sync cursor, status), `accounts`, `balance_snapshots`, `transactions`, `recurring_streams`, `budgets`, `goals`, `alerts`, `webhook_events`, `audit_log` (append-only via trigger). Money is `numeric(16,2)`. Plaid sign convention kept: positive amount = money out.

## 5. Webhook design

1. `POST /webhooks/plaid` is public but **must** carry a valid `Plaid-Verification` ES256 JWT: key fetched by `kid` (cached), token age ≤ 5 min, `request_body_sha256` compared in constant time to the **raw** body hash.
2. Insert into `webhook_events` keyed by body hash → duplicates are ignored (idempotent).
3. Respond 200 immediately, process asynchronously (Plaid retries for up to 24h on non-200).
4. `SYNC_UPDATES_AVAILABLE` → `syncItem()`, which loops `/transactions/sync` persisting each page and cursor in one DB transaction; a `TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION` error restarts from the last saved cursor.
5. Item problems update `plaid_items.status` and create a deduped alert that links to Link update mode. Failures are stored in `webhook_events.error`.
6. Safety net: a daily job calls `syncItem` for every healthy item in case a webhook is missed.

## 6. Security requirements

- **Tokens**: AES-256-GCM, per-row AAD (`plaid_item_id`), key id in the envelope for rotation. Production keys from a KMS/secret manager, not env. Plaintext tokens never logged, returned, or sent to the browser; logger redacts them.
- **Consent**: `consents` row required before `/link/token`; revocation triggers `/item/remove` and deletion. Separate scopes for AI analysis, notifications, IoT.
- **Auth/authz**: every query filtered by `user_id`; short-lived JWTs; add MFA on the app login (IdP) before using production Plaid data.
- **Transport/headers**: TLS only, HSTS, `no-store`, strict CORS to the web origin, rate limits on `/api/*` and `/webhooks/*` (TODO noted in `server.ts`).
- **Audit**: `audit_log` is append-only (trigger blocks update/delete); records link/unlink/export/deletion/webhook rejections; never stores secrets or transaction content.
- **DB**: least-privilege app role (no DDL, INSERT/SELECT only on `audit_log`), encrypted at rest and backups, separate sandbox and production Plaid secrets.
- **AI data minimization**: send category totals and recurring summaries, not raw descriptions or account numbers; log every AI call in the audit trail; user can disable.
- **Errors**: `ITEM_LOGIN_REQUIRED` → `needs_reauth` + alert + update-mode Link; other errors set `status='error'` with the code; no blind retry loops.
- **Compliance**: Plaid production access requires a completed application and privacy policy; single-user personal use should still follow this as the bar.
- **IoT/voice**: read-only by construction: no endpoint accepts device commands; devices get reminders, alerts, and summaries pushed out.

## 7. Phased implementation plan (ordered by ob's priorities)

**Phase 0: Setup (½ day).** Plaid dashboard account + sandbox keys, Railway project with Postgres, Vercel project, env vars, run migration. Exit: `/healthz` green.

**Phase 1: See where my money goes.** Link flow, token exchange and encryption, accounts, `/transactions/sync` with webhooks, spending-by-category, transaction list, net balance, re-auth UI. Exit: a sandbox bank syncs and the dashboard shows categories; reconnect flow works. *(Scaffold covers most of the backend for this phase.)*

**Phase 2: Bills, recurring, cash flow.** Recurring streams UI with confirm/dismiss, subscription list, 30-day forecast chart, low-balance and bill-due alerts by email (Resend), scheduled daily sync, unusual-spend alert tuning. Exit: forecast matches a hand-checked month.

**Phase 3: Savings and investing guidance.** Budgets and goals (emergency fund → debt → investing), savings opportunities (unused subscriptions, fee and duplicate detection), `/liabilities` for debt payoff plans, investing-readiness checklist (reserve funded, high-APR debt cleared), LLM-written weekly summary on minimized data.

**Phase 4: Hardening and production Plaid.** Production access, KMS keys, rate limiting, CORS, backups/restore drill, webhook replay tooling, tests, monitoring.

**Phase 5 (later): Voice/IoT, read-only.** Spoken daily summary and reminders only.

## 8. Starter code

Implemented in this repo: encrypted token storage, Link token create/exchange/update mode, unlink, cursor-based sync, recurring refresh, forecast, alert rules, verified webhooks, read-only data routes, migration runner, dev token helper, and a minimal React dashboard. The API passes `tsc --noEmit`; it has **not** been run against live Plaid or Postgres yet, and the web app has not been installed or built.

Quick start: see the README.
