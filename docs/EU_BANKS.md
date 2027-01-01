# EU banks (bunq, Revolut, ...) via Enable Banking

Plaid does not cover EU banks without a separate approval, so European accounts connect through [Enable Banking](https://enablebanking.com), a PSD2 open-banking API. Plaid code is kept and stays optional: leave `PLAID_CLIENT_ID` empty to run EU-only.

## One-time setup (about 10 minutes, free)

1. Sign in at <https://enablebanking.com/sign-in/> (email link, no contract).
2. **API applications → Add**: choose **Production** (real banks), keep "generate private key in the browser", set the name (users see it at the bank), and whitelist the redirect URL, e.g. `http://localhost:5173/` locally and your Vercel URL later. The browser downloads `<application-id>.pem`.
3. Activate it by pressing **Activate by linking accounts** and approving your bunq/Revolut accounts once. That makes the app active in *restricted mode*: it can read only accounts you linked yourself, free for personal use ([docs](https://enablebanking.com/docs/api/linked-accounts/)). Linking there does not authorise the API; the app's own Connect button does that.
4. Put these in `.env` (never in chat or git):
   - `ENABLE_BANKING_APP_ID`: the application id (the `.pem` filename)
   - `ENABLE_BANKING_PRIVATE_KEY`: the PEM contents, or `base64 -w0 <id>.pem` for one-line env vars
   - `ENABLE_BANKING_REDIRECT_URL`: exactly the URL whitelisted above
5. Run `npm run migrate` (adds migration 002), start the API and web app, click **Connect a bank**, choose Netherlands, search for bunq or Revolut.

Whether bunq and Revolut are offered is decided by Enable Banking's bank list (`GET /aspsps`); the bank picker shows exactly what it returns. Revolut's and bunq's coverage was not verified before building this.

## How it works

- `routes/eb.ts`: `/api/eb/banks`, `/api/eb/auth` (start; `state` is a signed 15 minute token bound to the user), `/api/eb/callback` (the bank redirects the browser back with `?code&state`; the web app posts them here).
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
