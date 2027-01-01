# Smart Treasury

Plaid-powered personal finance manager that treats your money like a corporate treasury: emergency reserve, bills, debt paydown, then yield. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Quick start (sandbox)
1. Create a Plaid developer account and copy sandbox keys.
2. `cp .env.example .env` and fill it in (generate `TOKEN_ENC_KEYS` and `JWT_SECRET` as described inside).
3. Start Postgres, then `npm install && npm run migrate`.
4. `npm -w apps/api run devtoken you@example.com` prints a dev JWT; paste it into the browser console: `localStorage.st_token = "<jwt>"`.
5. `npm run dev:api` and `npm run dev:web`. For webhooks locally, expose the API with a tunnel and set `PLAID_WEBHOOK_URL`.
6. Sandbox login in Link: `user_good` / `pass_good`.

Status: scaffold. API typechecks; not yet exercised against live services.
