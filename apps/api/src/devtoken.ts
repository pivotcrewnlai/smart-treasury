// Dev helper: create a user + bank_link consent and print a session JWT.  `npm -w apps/api run devtoken you@example.com`
import { SignJWT } from "jose";
import { config } from "./config.js";
import { pool } from "./db.js";

// Usage: npm -w apps/api run devtoken <email> [--days N]   (default 30 days, max 90). Always use the SAME email: each email is a separate user with its own bank connections.
const args = process.argv.slice(2);
const di = args.indexOf("--days");
const days = Math.min(Math.max(Number(di >= 0 ? args[di + 1] : 30) || 30, 1), 90);
const email = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--days") ?? "me@example.com";
const u = await pool.query("INSERT INTO users(email) VALUES ($1) ON CONFLICT (email) DO UPDATE SET email=EXCLUDED.email RETURNING id", [email]);
const id = u.rows[0].id as string;
await pool.query(
  "INSERT INTO consents(user_id,scope,policy_version) SELECT $1,'bank_link','2027-01' WHERE NOT EXISTS (SELECT 1 FROM consents WHERE user_id=$1 AND scope='bank_link' AND revoked_at IS NULL)", [id]);
const n = (await pool.query("SELECT count(*)::int n FROM plaid_items WHERE user_id=$1", [id])).rows[0].n;
const others = (await pool.query("SELECT count(*)::int n FROM plaid_items WHERE user_id<>$1 AND provider='enable_banking'", [id])).rows[0].n;
console.error(`User ${email}: ${n} bank connection(s), token valid ${days} days.`);
if (!n && others) console.error("WARNING: this email has no bank connections but another user does. If you connected banks before, you used a different email: run this again with that one.");
console.log(await new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setSubject(id).setExpirationTime(`${days}d`).sign(new TextEncoder().encode(config.JWT_SECRET)));
await pool.end();
