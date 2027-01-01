// Creates .env from .env.example with generated secrets. Safe to re-run: never overwrites an existing .env.
// You still paste PLAID_CLIENT_ID and PLAID_SECRET (sandbox keys) into .env yourself.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

if (existsSync(".env")) { console.log(".env already exists, leaving it alone."); process.exit(0); }
const set = (text, key, value) => text.replace(new RegExp(`^${key}=.*$`, "m"), `${key}=${value}`);
let env = readFileSync(".env.example", "utf8");
env = set(env, "TOKEN_ENC_KEYS", `k1:${randomBytes(32).toString("base64")}`);
env = set(env, "JWT_SECRET", randomBytes(32).toString("hex"));
env = set(env, "PLAID_WEBHOOK_URL", "http://localhost:8080/webhooks/plaid"); // placeholder; real webhooks need a public URL
writeFileSync(".env", env, { mode: 0o600 });
console.log("Created .env. For EU banks (bunq, Revolut) follow docs/EU_BANKS.md: after downloading your Enable Banking key run `npm run eb:key -- <file.pem>`.");
console.log("Only if you also use Plaid: open .env and fill in PLAID_CLIENT_ID and PLAID_SECRET (Plaid dashboard > Developers > Keys > Sandbox).");
