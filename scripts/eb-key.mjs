// Stores your Enable Banking application in .env without you pasting a key anywhere.
// Usage: npm run eb:key -- ~/Downloads/<application-id>.pem     (the file name is the application id)
import { createPrivateKey } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

const file = process.argv[2];
if (!file || !existsSync(file)) { console.error("Usage: npm run eb:key -- /path/to/<application-id>.pem"); process.exit(1); }
if (!existsSync(".env")) { console.error("No .env yet: run `npm run setup` first."); process.exit(1); }
const pem = readFileSync(file, "utf8");
try { createPrivateKey(pem); } catch { console.error("That file is not a valid private key."); process.exit(1); }
const appId = basename(file).replace(/\.pem$/i, "");
if (!/^[0-9a-f-]{36}$/i.test(appId)) console.warn(`Warning: "${appId}" does not look like an application id; check ENABLE_BANKING_APP_ID in .env.`);
let env = readFileSync(".env", "utf8");
const set = (k, v) => { env = new RegExp(`^${k}=`, "m").test(env) ? env.replace(new RegExp(`^${k}=.*$`, "m"), `${k}=${v}`) : env + `\n${k}=${v}\n`; };
set("ENABLE_BANKING_APP_ID", appId);
set("ENABLE_BANKING_PRIVATE_KEY", Buffer.from(pem).toString("base64"));
// .env files created before EU support lack this line; default to the HTTPS dev URL unless one is already set.
if (!/^ENABLE_BANKING_REDIRECT_URL=\S/m.test(env)) set("ENABLE_BANKING_REDIRECT_URL", "https://localhost:5173/");
writeFileSync(".env", env, { mode: 0o600 });
console.log(`Saved application ${appId} and its key to .env (the key is never printed). Restart the API.`);
console.log("You can delete the downloaded .pem or keep it somewhere private; do not commit it.");
