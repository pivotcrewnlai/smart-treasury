# Smart Treasury

## Project overview

Smart Treasury is a personal finance dashboard that treats personal money like a corporate treasury: understand spending, cover bills, forecast cash flow, and then plan reserves, debt paydown, and investing. The current implementation is a local-first, multi-user-ready web app with user-scoped financial data and development JWT authentication.

The two bank-data providers are:

- **Enable Banking** for EU/PSD2 accounts. This is the primary path for accounts such as bunq and Revolut. It supports bank discovery, signed authorization round trips, account/balance/transaction sync, consent renewal, scheduled sync, and user-triggered refresh.
- **Plaid** for US accounts. It is optional and can be left unconfigured. The implementation includes Link, token exchange, cursor-based transaction sync, recurring streams, verified webhooks, and re-authentication.

The dashboard includes net worth, accounts, transactions and CSV export, spending analysis, recurring income and bills, manual bill overrides, a 30-day cash-flow forecast, alerts, bank connection health, manual bill-payment instructions, and optional bunq draft payments. Transactions are normalized into one reporting currency, EUR by default, while retaining their original amounts and currencies.

The repository and its documentation are in English. Some phase/status passages in `README.md` and `docs/ARCHITECTURE.md` describe the original scaffold; use the source, package scripts, and CI workflow for current behavior.

## Technology stack

- **Runtime:** Node.js 20 or newer locally; CI uses Node 22.
- **Repository:** npm workspaces with a committed `package-lock.json`; workspaces are `apps/api` and `apps/web`.
- **Language:** TypeScript with strict type checking and ECMAScript modules.
- **API:** Fastify 5, `pg`, Zod, `jose`, the Plaid SDK, and `tsx` for direct TypeScript execution.
- **Web:** React 18, Vite 5, plain CSS, inline SVG charts, `react-plaid-link`, `qrcode`, and the Inter variable font.
- **Database:** PostgreSQL 15 or newer; the supplied Compose service uses PostgreSQL 16.
- **External services:** Plaid, Enable Banking, Frankfurter/ECB exchange rates, and optionally bunq draft payments.

There is no lint, formatter, or frontend test-runner configuration. The API has no compiled production build step: both development and `start` execute TypeScript through `tsx`.

## Repository layout

```text
apps/
  api/
    src/
      server.ts             Fastify bootstrap, response headers, errors, routes, scheduler
      config.ts             Zod-validated environment; loads the repository-root .env
      db.ts                 Shared pg pool and transaction helper
      migrate.ts            Ordered SQL migration runner
      devtoken.ts           Development user/consent/JWT helper
      lib/                  Auth, encryption, audit, Plaid, Enable Banking, FX, payment kind,
                            and kid.ts/noAccount.ts/payLink.ts, which the web app imports too (keep them free of imports)
      routes/               HTTP endpoints for linking, data, refresh, webhooks, and payments
      services/             Sync, categorization, transfers, recurring, bills, forecast,
                            alerts, scheduling, payment rules/matching, and bunq integration
    scripts/                Standalone unit, database, mock-integration, and sandbox checks
  web/
    src/
      App.tsx               Application shell, hash navigation, connection banners
      api.ts                Fetch wrapper and development bearer-token handling
      ConnectBank.tsx       Plaid and Enable Banking connection/reconnection flows
      Alerts.tsx            Current low-balance, price-increase and unusual-transaction alerts
      Summary.tsx           Headline financial metrics
      CashFlow.tsx          30-day projection and event timeline
      Bills.tsx             Detected/manual bills and overrides
      Spending.tsx          Spending charts, categories, merchants, and drill-down
      Accounts.tsx          Account cards, filtering, and sorting
      Transactions.tsx      Transaction table, filters, paging, and CSV export
      Banks.tsx             Institution balances, health, and refresh
      Pay.tsx               Saved payees and optional bunq draft-payment flow
      PayDrawer.tsx         QR/copy details for paying a bill in an external bank app
      payInput.ts           Reads pasted invoices, SEPA QR text and payment links
      payInputNo.ts         The same for Norwegian invoices (account number, KID, kroner)
      scenario.ts           "What if" cash flow; imports the forecast maths from apps/api/src/services/forecastMath.ts (keep that file import-free)
      metrics.ts            Pure number, chart-shape and colour helpers (tested by test:metrics)
      Section.tsx, ui.tsx   Shared layout, charts, sorting, paging, and state components
      format.ts             Money, category, and date formatting
      Theme.tsx             System/light/dark theme preference
      styles.css            Application styling
    vite.config.ts          React plugin, API proxy, optional local HTTPS
db/migrations/              Numbered PostgreSQL migrations, currently 001 through 015
scripts/setup-env.mjs       Creates .env with generated local secrets; never overwrites it
scripts/eb-key.mjs          Stores an Enable Banking PEM in .env without printing the key
scripts/db.mjs              Database backup and confirmed restore
certs/                      Optional git-ignored mkcert files for local HTTPS
backups/                    Git-ignored database dumps
docs/                       Architecture, operations, provider, currency, and payment guides
.github/workflows/          CI and same-repository PR review/auto-merge automation
```

## Runtime architecture

### Processes and request flow

- The API listens on `127.0.0.1:8080` by default. `HOST` and `PORT` are configurable; loopback is the deliberate default because the API handles bank data.
- Vite serves the frontend on port 5173 and proxies `/api` to `http://127.0.0.1:8080`.
- If `certs/localhost-key.pem` and `certs/localhost.pem` exist, Vite automatically serves HTTPS. Enable Banking setup normally uses `https://localhost:5173/` as the exact registered redirect URL.
- `/healthz` is public. `/webhooks/plaid` is public but requires a valid Plaid ES256 verification JWT over the exact raw request body. Current `/api` route modules all use the bearer-JWT `requireUser` guard.
- Authentication is development scaffolding: an HS256 JWT's `sub` is the internal user UUID. The frontend reads a token from `localStorage.st_token`; there is no interactive username/password login or identity-provider integration yet.
- API responses use `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, and HSTS. CORS and rate limiting remain explicit TODOs in `apps/api/src/server.ts`.

### Data and bank sync

Both providers reuse the historically named `plaid_items`, `accounts`, `transactions`, and `recurring_streams` tables. Provider-specific external IDs are namespaced where needed. Every user-facing financial query must be scoped by the authenticated user ID.

- **Plaid:** the server exchanges and encrypts access tokens, fetches accounts, and pages through `/transactions/sync`. Each transaction page and its cursor are committed together. Recurring streams and alerts are refreshed after sync. Signed webhooks trigger sync or update connection health; duplicates are ignored by request-body hash.
- **Enable Banking:** the server signs short-lived RS256 provider JWTs. The browser returns the one-time authorization `code` and signed, user-bound `state` to `/api/eb/callback`. The encrypted session ID is stored on the shared item row. Account identification hashes preserve history across reauthorization.
- Enable Banking sync fetches booked transactions and re-reads the seven days before the previous sync for idempotent late/corrected bookings. It categorizes transactions, normalizes currency, detects recurring streams and own-account transfers, matches manually paid bills, and evaluates alerts.
- The in-process scheduler checks every five minutes for due Enable Banking connections and normally syncs each at six-hour intervals. It persists the next allowed run, catches up after startup, and does not send PSU presence headers. User-triggered refreshes do send PSU headers, are rate-limited by the application, and honor provider 429 pauses. Disable the scheduler with `ENABLE_SCHEDULER=false`.

### Money, bills, and payments

- Stored transaction amounts follow the bank/Plaid convention: **positive is money out; negative is money in**. Own-account transfers are flagged and excluded from spending, income, everyday-spend averages, bills, and related alerts.
- `BASE_CURRENCY` defaults to `EUR`. `transactions.amount` and `iso_currency` hold reporting-currency values; `original_amount`, `original_currency`, `fx_rate`, and `fx_source` preserve conversion details. Exact conversion uses scaled integers/`bigint`, two decimal places, and half-away-from-zero rounding. Historical ECB rates are cached in `fx_rates`; unavailable rates remain pending for a later sync.
- Recurring data comes from Plaid's recurring endpoint or Enable Banking history heuristics. `bill_overrides` keeps user edits and manual bills separate from detected streams so later syncs do not erase them. Forecast logic combines available depository cash, recurring inflows, merged bills, and usual everyday spending.
- Bills on NOK accounts also keep their own amounts (`recurring_streams.native_*`), because that is what must be paid; totals use the converted `average_amount`. AvtaleGiro makes such a bill automatic, eFaktura/KID keeps it open. See `docs/PAY_BY_HAND.md`.
- **Manual bill payment** only creates an EPC QR payload or copy-ready payment details and a local log entry. It does not contact a bank and does not require `PAYMENTS_ENABLED`. A later sync can match the outgoing bank transaction and mark the entry paid.
- **bunq payments** create a draft that still requires acceptance in the bunq app. The integration deliberately uses bunq's `/draft-payment` endpoint, not its direct payment endpoint. See the safety controls below.

## Setup and local development

Prerequisites are Node 20+, npm, and PostgreSQL 15+. Docker Compose can provide PostgreSQL with a named persistent volume.

From the repository root:

```bash
npm ci
npm run setup                 # creates .env once; fill in the provider settings you need
docker compose up -d          # starts the st-pg PostgreSQL 16 container
npm run migrate
npm -w apps/api run devtoken -- you@example.com --days 90
```

Always reuse the same email for the same local user and bank connections. Then run the processes in separate terminals:

```bash
npm run dev:api               # tsx watch src/server.ts
npm run dev:web               # Vite on port 5173
```

Open the shown HTTP or HTTPS URL and set the printed development token in the browser console:

```js
localStorage.st_token = "<the JWT>";
```

Reload after setting it. Configure Plaid using `README.md`, or Enable Banking and local HTTPS using `docs/EU_BANKS.md`. Plaid can remain empty in an EU-only setup. `npm run eb:key -- /path/to/<application-id>.pem` imports an Enable Banking key into `.env` without printing it.

Useful development commands:

```bash
npm -w apps/api run devtoken -- you@example.com --days 30
npm -w apps/api run seed -- you@example.com   # real Plaid sandbox data; prints a JWT
npm run migrate                              # applies only unrecorded migration files
npm -w apps/api run start                    # non-watch API execution through tsx
```

## Build, checks, and tests

### Standard checks

```bash
npm run typecheck              # API and API scripts: tsc --noEmit
npm -w apps/web run build      # frontend tsc, then Vite production build into apps/web/dist
```

Run both for changes shared by or affecting the application. There is no root-level aggregate `test` or `build` script.

### Offline unit checks

These are standalone `tsx` scripts with explicit assertions and process exit codes; they do not use Jest, Vitest, or another test framework. They need no database or external network.

```bash
npm -w apps/web run test:metrics     # dashboard headline, change, error and stale-response helpers
npm -w apps/web run test:payinput    # pasted invoices, SEPA QR text and payment links
npm -w apps/api run test:fx          # exact FX arithmetic, normalization, categorization
npm -w apps/api run test:bills       # recurrence, bill merging/overrides, payment kinds
npm -w apps/api run test:forecast    # cash-flow mathematics
npm -w apps/api run test:transfers   # own-account transfer pairing and categorization
npm -w apps/api run test:payments    # payment gates, IBANs, limits, confirmation
npm -w apps/api run test:payhelpers  # EPC QR, Norwegian KID/accounts, paid matching
npm -w apps/api run test:bunq        # bunq environment guards and draft body
```

Add comparable pure checks under `apps/api/scripts` when changing pure business logic, and expose them through `apps/api/package.json`. Match the existing explicit `PASS`/`FAIL` style rather than introducing a new framework without a project decision.

### Database and mock integration checks

These require a migrated database and valid `DATABASE_URL`, `TOKEN_ENC_KEYS`, and `JWT_SECRET`. Use a **disposable local test database**, not the database containing real bank connections. The scripts insert/update/delete test data; cleanup is not uniformly failure-safe. In particular, `e2e:eb` clears the shared `fx_rates` cache before and after its run, and the bunq mock flow writes bunq installation state. The scripts bind local ports, so run them sequentially unless their supported port overrides are set.

```bash
npm -w apps/api run e2e:eb          # real API against local Enable Banking and FX mocks
npm -w apps/api run e2e:transfers   # transfer detection against local Postgres
npm -w apps/api run e2e:transactions # full-period transactions and bill totals over the API
npm -w apps/api run e2e:pay         # API payment gates without a bank provider
npm -w apps/api run e2e:bunq        # real API/client against a local bunq mock
npm -w apps/api run e2e:billpay     # manual-payment records and bank-transaction matching
```

`e2e:eb` verifies provider JWTs, connection/callback, sync and idempotency, FX, recurring/bills/forecast reads, scheduler and PSU-header behavior, rate limiting, reauthorization, and unlink. The bunq mock checks request signing and confirms that only draft payments are attempted. Neither mock test proves compatibility with the real provider.

The live Plaid sandbox check is separate:

```bash
# First run migrations and start the API with Plaid sandbox credentials.
npm -w apps/api run e2e
```

It refuses to run unless `PLAID_ENV=sandbox`, exercises the real Plaid sandbox, and cleans up its test user. Public webhook delivery still requires a reachable public webhook URL and separate testing.

### CI

`.github/workflows/ci.yml` runs on pushes to `main` and pull requests. With Node 22 and a PostgreSQL 16 service, it runs:

1. `npm ci`
2. API typecheck and web production build
3. `test:metrics`, `test:payinput`, `test:fx`, `test:bills`, `test:forecast`, `test:transfers`, and `test:payhelpers`
4. Migrations, `e2e:transactions`, `e2e:billpay`, and `e2e:eb` with generated CI encryption settings

The current CI job does not run `test:payments`, `test:bunq`, `e2e:transfers`, `e2e:pay`, `e2e:bunq`, or the live Plaid check; run the relevant ones locally when changing those areas.

## Code and database conventions

- Use TypeScript, strict null handling, two-space indentation, double quotes, and semicolons, following nearby code. Keep comments concise and in English.
- The API extends `tsconfig.base.json`: NodeNext modules, ES2022, `strict`, and `noUncheckedIndexedAccess`. Use `.js` suffixes in relative API imports even though source files are `.ts`; this is required by the NodeNext style already used. The web workspace uses bundler resolution and extensionless relative imports.
- API configuration is centralized and validated in `apps/api/src/config.ts`. Required settings fail at startup. The root `.env` is loaded automatically, and variables already present in the shell take precedence.
- Use the shared `pool` for queries and `tx()` for multi-statement writes that must commit or roll back together. Use parameterized SQL and preserve `user_id` authorization predicates on user-owned data.
- Route input is validated manually or with Zod. Preserve the existing sanitized error responses and log redaction; upstream SDK/HTTP errors can contain sensitive request headers.
- Keep provider-specific transport in `lib`, orchestration and financial rules in `services`, and HTTP concerns in `routes`. Keep frontend request handling in `api.ts` and reuse `Section`, `ui.tsx`, and `format.ts` for common UI behavior.
- Schema changes belong in a new sequentially numbered file under `db/migrations`. Do not edit a migration already applied to a persistent database. Migrations are sorted lexically and recorded in `schema_migrations`; the runner does not wrap each whole file in a transaction, so keep every file valid under that execution model.
- Bank connections and their history must survive upgrades. Schema changes must be additive or otherwise non-destructive; never require deletion of the database volume, `.env`, or `TOKEN_ENC_KEYS`. Back up before data-sensitive work.
- Generated `dist`, `node_modules`, local environment files, certificates, PEM files, logs, and backups are git-ignored and should not be committed.

## Security and data-safety requirements

- Never commit, print, or place in chat any `.env` contents, Plaid secrets, Enable Banking private keys, bunq API keys, JWTs, bank return URLs containing one-time codes, database dumps, or real transaction data.
- Bank/session secrets use AES-256-GCM envelopes with per-record associated data. `TOKEN_ENC_KEYS` is a comma-separated `keyId:base64Key` list: the first key encrypts new values and all listed keys decrypt old values for rotation. Each key must decode to 32 bytes. Preserve old keys until every value that needs them has been rotated.
- Audit metadata must not contain tokens, account numbers, or transaction contents. `audit_log` is append-only at the database level. Keep the existing redaction and avoid serializing complete provider errors or request configurations.
- Development JWTs are bearer credentials in browser local storage. Replace scaffold authentication with an appropriate identity provider and add the outstanding CORS/rate-limit hardening before production use with real financial data.
- Keep Enable Banking PSU headers limited to actions the user actually triggers. Do not lower background sync intervals without accounting for bank fetch limits and persisted rate-limit pauses.
- Payments require both `PAYMENTS_ENABLED=true` and the user's payment setting. They are limited to validated saved EUR payees, a 24-hour new-payee cooling-off period, configurable limits within hard ceilings, short-lived prepared drafts, and confirmation by repeating the amount and IBAN suffix. Production bunq access additionally requires `BUNQ_ENV=production` and `BUNQ_ALLOW_PRODUCTION=true`; sandbox keys and production keys cannot be interchanged.
- The bunq API key stays in local configuration and is not stored in the database. The encrypted bunq installation and private key are stored so restarts do not register a new device; session tokens remain in memory. Review `docs/BUNQ.md` before any payment-related change or real-account test.

## Backups, deployment, and project workflow

Backup and restore commands are:

```bash
npm run db:backup
npm run db:restore -- backups/<file>.dump --yes
```

Backups use the `st-pg` container when available, otherwise local `pg_dump`/`pg_restore`; only the newest 14 dumps are retained. Restore replaces the target database and therefore requires `--yes`. Dumps contain transaction data in plain text and encrypted bank sessions. Keep dumps private and preserve the matching `.env` separately and securely: without its encryption keys, restored bank sessions cannot be decrypted. Never use volume-deleting Compose/Docker commands on the only copy of the data.

The repository currently supplies local runtime configuration, not an automated deployment pipeline. `docker-compose.yml` starts only PostgreSQL; the API and web app run as separate Node processes. `apps/web/dist` is the static frontend artifact. `docs/ARCHITECTURE.md` names Vercel, Railway/Render, and hosted PostgreSQL as deployment targets, but there are no provider manifests, application Dockerfiles, or deployment jobs in the repository. Production hardening and provider verification remain necessary before treating those targets as ready deployments.

GitHub's same-repository PR automation reviews eligible PRs, runs fixes/checks, and enables squash auto-merge only after CI passes. Its workflow requires manual handling for destructive/data-sensitive migrations, token encryption or key handling, authentication/JWT changes, and uncertain data-safety changes. Do not commit secrets or real bank data, and do not push directly to `main` as part of that workflow.

When changing commands, module boundaries, financial rules, or operational behavior, update this file and the relevant document in `docs/` so the next agent does not have to reconstruct the architecture from stale notes.
