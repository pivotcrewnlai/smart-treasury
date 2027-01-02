# EU banks (bunq, Revolut, ...) via Enable Banking

Plaid does not cover EU banks without a separate approval, so European accounts connect through [Enable Banking](https://enablebanking.com), a PSD2 open-banking API. Plaid code is kept and stays optional: leave `PLAID_CLIENT_ID` empty to run EU-only.

## One-time setup (about 15 minutes, free)

Everything below happens on **your own computer** (`npm run setup` already created `.env` there). Do not put the Enable Banking key in the cloud environment: it gives read access to your real bank data, so keep it where only you can read it.

1. **Local HTTPS.** Enable Banking's production apps are documented with `https://` redirect URLs (a Firefly III guide says production requires HTTPS). I could not confirm whether plain `http://localhost` is accepted, so use HTTPS and avoid the question:
   - install [mkcert](https://github.com/FiloSottile/mkcert) (`brew install mkcert`), then once: `mkcert -install`
   - in the repo root: `mkdir certs && mkcert -cert-file certs/localhost.pem -key-file certs/localhost-key.pem localhost`
   - `npm run dev:web` now serves **https://localhost:5173** automatically when `certs/` exists (it is git-ignored).
2. Sign in at <https://enablebanking.com/sign-in/> (email link, no contract).
3. **API applications → Add**: choose **Production**, keep "generate private key in the browser", set the name (you will see it at the bank), description, and data-protection email (your own), and whitelist the redirect URL `https://localhost:5173/`. Your browser downloads `<application-id>.pem`.
4. **Activate by linking accounts**: approve your bunq and Revolut accounts once. That makes the app active in *restricted mode*: it can read only accounts you linked yourself, free for personal use ([docs](https://enablebanking.com/docs/api/linked-accounts/)). This does not authorise the API; the app's own Connect button does that.
5. Save the key into `.env` without pasting it anywhere: `npm run eb:key -- ~/Downloads/<application-id>.pem`. It writes `ENABLE_BANKING_APP_ID` and `ENABLE_BANKING_PRIVATE_KEY` (base64, never printed). `ENABLE_BANKING_REDIRECT_URL` is already `https://localhost:5173/` in `.env.example`; if your `.env` predates this, set it to the exact URL you whitelisted.
6. Run `npm run migrate`, restart `npm run dev:api` and `npm run dev:web`, open https://localhost:5173, click **Connect a bank**, choose Netherlands, search for bunq or Revolut.

If Enable Banking does accept `http://localhost:5173/` you can use that instead; the only requirement is that `.env` and the whitelist match exactly.

Whether bunq and Revolut are offered is decided by Enable Banking's bank list (`GET /aspsps`); the bank picker shows exactly what it returns. Revolut's and bunq's coverage was not verified before building this.

## How it works

- `routes/eb.ts`: `/api/eb/banks`, `/api/eb/auth` (start; `state` is a signed 30 minute token bound to the user), `/api/eb/callback` (the bank redirects the browser back with `?code&state`; the web app posts them here).
- `lib/enablebanking.ts`: signs a short-lived RS256 JWT per call (`kid` = application id); read-only endpoints only. No payment endpoints are used.
- Connections are stored as `plaid_items` rows with `provider='enable_banking'`, so accounts, transactions, alerts and the dashboard work unchanged. The session id is encrypted like a Plaid token.
- `services/syncEb.ts`: balances plus booked transactions (re-reads the last 7 days each time, idempotent). Amounts keep the app convention, positive = money out.
- `services/categorize.ts`: open banking has no categories, so a keyword ruleset (Dutch/EU merchants) assigns Plaid-style categories and flags own-account transfers. It is a heuristic; expect to tune it on real data.
- `services/recurringEb.ts`: detects bills, subscriptions and salary from history (3+ bookings, steady interval, similar amount).

## Limits to know about

- **Consent expires** after at most 180 days (PSD2). The item becomes `needs_reauth`, an alert appears, and **Reconnect bank** re-runs the flow; history is kept (accounts match on a stable hash).
- Banks allow roughly 4 unattended fetches per day per account. Plaid-style webhooks do not exist here: use the scheduled daily sync (not built yet) and manual refresh.
- Restricted mode only works for accounts linked in the Enable Banking panel.

## Testing without credentials

`npm -w apps/api run e2e:eb` starts the real API against a local mock of the Enable Banking API (it verifies the RS256 JWT on every call) and checks connect, callback, sync, categories, recurring detection, idempotent re-sync, expiry to re-auth, and disconnect. It needs local Postgres and the usual env vars, but no keys. It has not been run against the real Enable Banking service.

## If the bank's app opens the return address on your phone

`localhost` on the phone is the phone, so the page fails. Nothing is lost: copy the full address from the phone's browser (`https://localhost:5173/?code=…&state=…`), send it to your computer privately (not by email or chat; a note-to-self app or USB is fine), and paste it into **Connect a bank → "Bank opened the wrong device?"**. The state is a signed token bound to your login, so it works from any browser where you are signed in, within 30 minutes; the bank's own code expires sooner, so do it right away. Opening the pasted address directly in the computer's browser also works. Keep the address private: it contains the one-time code. The app never logs it.

## How fresh the data is (and the bank limits behind it)

Source: Enable Banking's [FAQ](https://enablebanking.com/docs/faq) (questions on PSU headers and 429). Many banks allow only **about 4 unattended data fetches a day** per account, and return `429 ASPSP_RATE_LIMIT_EXCEEDED`; Enable Banking says there is no way around that for background fetches and to try again after 6 hours. The limit is lifted when a person is actively using the app, which is signalled by sending "PSU headers" (`Psu-Ip-Address`, `Psu-User-Agent`, ...) on a fetch that person triggered. Whether bunq and Revolut have limits of their own beyond this is not documented there; I could not verify it, so the app reacts to a 429 instead of assuming.

What the app does:
- **Unattended sync** every 6 hours per connection (`EB_BACKGROUND_INTERVAL_HOURS`, default 6, so at most 4 a day), without PSU headers. The next allowed time is stored in the database, so restarting the app cannot exceed it. The app only runs while your computer is on; when it starts it catches up on whatever is due.
- **You are here**: opening the dashboard refreshes connections older than 15 minutes, and **Refresh now** fetches immediately, both with your PSU headers (your browser's user agent and language, and the address the API sees; set `EB_PSU_IP` to your public IP if a bank rejects `127.0.0.1`). PSU headers are never sent on unattended syncs: they would misstate that you are present, and banks may block the app for it. Repeated refreshes within a minute are skipped.
- **Fewer calls**: account details are fetched only the first time; each sync is one balances call and one transactions call per account, re-reading the last 7 days.
- **On a 429** the connection pauses for 6 hours and the dashboard says when it can try again. Nothing else is retried in a loop.
- The **Your banks** panel shows when each account was last updated, any pause or error code, and a warning 14 days before the bank access ends.

## Moves between your own accounts

A top-up such as DNB -> Revolut or Revolut -> bunq is not spending and not income. After each sync the app marks both sides as transfers when
(1) the bank names the IBAN of one of your other connected accounts, or (2) an outgoing and an incoming booking in two of your accounts have the
same amount (after conversion to EUR, with a small allowance for NOK rates) within 5 days. Currency exchanges, round-ups, transfers to
pockets or portfolios, and bank corrections within one account are also recognized from the bank's description. Marked rows are left out of
spending, income, everyday-spend average, bills and alerts, and show as TRANSFER_OUT / TRANSFER_IN in the transactions table. The Spending
and Income filters and totals leave them out; use Transfers to inspect them. Both accounts must be connected for method 2 to work.
Tests: `npm -w apps/api run test:transfers` and `npm -w apps/api run e2e:transfers` (local Postgres).
