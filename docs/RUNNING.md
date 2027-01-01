# Running it on your own computer without losing your bank connections

What a saved bank connection consists of, and what can lose it:

| Piece | Where it lives | What loses it |
|---|---|---|
| The connection and your data | Postgres database `smart_treasury` | deleting the container's volume (`docker rm -v`, `docker compose down -v`, `docker system prune --volumes`, resetting Docker Desktop) |
| The key that unlocks the saved bank session | `TOKEN_ENC_KEYS` in `.env` | deleting or regenerating `.env` |
| Your login to the dashboard | token in the browser (`localStorage.st_token`), signed with `JWT_SECRET` in `.env` | token expiry, clearing browser data, changing `JWT_SECRET` |

**Safe by design:** `git pull`, `npm install`, `npm run setup` (never overwrites an existing `.env`), `npm run eb:key` (touches only the Enable Banking lines), `npm run migrate` (only adds, never drops; applied files are recorded and skipped) and restarting the API or your PC do **not** remove a connection. An expired login token looks like "no data" but the connection is intact: just create a new token.

**Bank consent itself** lasts at most about 180 days. After that the dashboard shows "Reconnect bank"; that is the bank's rule, not a lost connection.

## 1. Login that lasts (30 days by default, up to 90)

```
npm -w apps/api run devtoken -- you@example.com --days 90
```
Use the **same email every time**: each email is a separate user with its own connections. The command prints how many bank connections that user has and warns if you picked a different email than before. Paste the token once with `localStorage.st_token = "<token>"`. Treat it like a password: anyone with it can read your data. To revoke every token, change `JWT_SECRET` in `.env` (you will need a new token). The API listens on `127.0.0.1` only, so nothing else on your network can reach it.

## 2. Backups

```
npm run db:backup                 # writes backups/smart_treasury-<time>.dump, keeps the newest 14
npm run db:restore -- backups/<file>.dump --yes     # replaces the database with that dump
```
The dump has your transactions in plain text. Keep `backups/` private (it is git-ignored) and copy the dump **together with `.env`** somewhere safe (an encrypted drive or password manager attachment): without the same `TOKEN_ENC_KEYS` the saved bank sessions in a dump cannot be read and you would have to reconnect. Take a backup before every update.

## 3. Make the database survive restarts (one time, about 5 minutes)

Your current `st-pg` container was started with `docker run` and no restart policy. Postgres stores its data in an anonymous Docker volume, so stopping, restarting and rebooting keep it, but the container does not start by itself after a reboot, and the data is easy to orphan. Move to a named volume without losing anything:

```
npm run db:backup                          # 1. safety copy (check the file exists)
docker stop st-pg && docker rename st-pg st-pg-old
docker compose up -d                       # 2. new st-pg with a named volume and restart policy
sleep 5; npm run migrate                   # creates the empty schema
npm run db:restore -- backups/<newest>.dump --yes     # 3. load your data into it
```
Then start the API and check the dashboard still shows bunq with its transactions. **Only after that works**, remove the old one: `docker rm -v st-pg-old`. If anything looks wrong, `docker rm -f st-pg && docker rename st-pg-old st-pg && docker start st-pg` puts everything back.

If you would rather keep the current container: `docker update --restart unless-stopped st-pg` gives it the restart policy, and the backups above cover the rest.
