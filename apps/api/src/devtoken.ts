// Dev helper: create a user + bank_link consent and print a session JWT.  `npm -w apps/api run devtoken you@example.com`
import { SignJWT } from "jose";
import { config } from "./config.js";
import { pool } from "./db.js";

const email = process.argv[2] ?? "me@example.com";
const u = await pool.query("INSERT INTO users(email) VALUES ($1) ON CONFLICT (email) DO UPDATE SET email=EXCLUDED.email RETURNING id", [email]);
const id = u.rows[0].id as string;
await pool.query(
  "INSERT INTO consents(user_id,scope,policy_version) SELECT $1,'bank_link','2027-01' WHERE NOT EXISTS (SELECT 1 FROM consents WHERE user_id=$1 AND scope='bank_link' AND revoked_at IS NULL)", [id]);
console.log(await new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setSubject(id).setExpirationTime("12h").sign(new TextEncoder().encode(config.JWT_SECRET)));
await pool.end();
