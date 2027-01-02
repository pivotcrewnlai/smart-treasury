# bunq draft payments

The app can hand a payment to bunq as a **draft**. Nothing is paid until you accept the draft in the bunq app. The app never calls bunq's direct payment endpoint.

## Try it on bunq's test system first
1. In bunq's developer portal make a sandbox user and copy its API key (it starts with `sandbox_`).
2. In your local `.env` (never in chat): `BUNQ_API_KEY=sandbox_...`, `PAYMENTS_ENABLED=true`. Restart the API.
3. In the app, open Payments: switch payments on, save a payee, wait out the 24 hour cooling-off, prepare a payment and confirm it. A draft shows up in the bunq sandbox app.

## Safety rules built in
- A key that does not start with `sandbox_` is refused (and never sent to bunq) unless `BUNQ_ENV=production` **and** `BUNQ_ALLOW_PRODUCTION=true`. Leave both alone until you decide to use your real account.
- Saved payees only, a 24 hour wait for new payees, per-payment and per-day limits, a confirm step and a log.
- Not yet checked against the live bunq service; the sandbox was refusing new test users when this was written.
- The session is rebuilt each time the API starts. Before using a real account, the registered device and key handling should be reviewed.

## Using your real account (after the sandbox works, or when you choose to)
1. In bunq (Settings, Security & Settings, Developers, API keys) make an API key. It goes only in your local `.env`.
2. In `.env`: `BUNQ_API_KEY=<key>`, `BUNQ_ENV=production`, `BUNQ_ALLOW_PRODUCTION=true`, `PAYMENTS_ENABLED=true`. Optionally `BUNQ_MONETARY_ACCOUNT_ID` to pick the account; otherwise the first active one is used.
3. `git pull`, `npm run migrate` (adds `bunq_link`, additive), restart the API.
4. Save your own other account as a payee, **wait 24 hours** (the cooling-off), then prepare 0.01 EUR and confirm. A draft appears in the bunq app; accept it there.
To go back: remove `BUNQ_ALLOW_PRODUCTION` or the key; the app then creates nothing.

## What is stored
The installation (RSA key and installation token) is stored encrypted with `TOKEN_ENC_KEYS`, like the bank tokens, so the app does not register a new device at every restart. The API key is never stored in the database or logged. Session tokens live in memory only.

## What the 0.01 EUR try is the first real test of
Everything in this code was tested against a local fake of bunq built from bunq's documentation, not against bunq itself. The first real run checks: the installation and device registration, the request signing, the draft body format (`entries` with `counterparty_alias`), and that the draft shows up in your app. If bunq rejects any of those, the log shows bunq's message and nothing is paid.
