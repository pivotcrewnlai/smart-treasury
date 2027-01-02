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
