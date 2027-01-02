// Checks that /transactions returns a whole period, /bills totals add up and alerts can be dismissed, against a real (local) Postgres. Needs a migrated DB + DATABASE_URL.
// Run: npm -w apps/api run e2e:transactions
import Fastify from "fastify";
import { SignJWT } from "jose";
import { config } from "../src/config.js";
import { pool } from "../src/db.js";
import { dataRoutes } from "../src/routes/data.js";

let failed = 0;
const step = (n: string, ok: boolean, d = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${ok ? "" : "  " + d}`); if (!ok) failed++; };
const key = Date.now();
const u = (await pool.query("INSERT INTO users(email) VALUES ($1) RETURNING id", [`tx+${key}@example.com`])).rows[0].id as string;
const app = Fastify();
try {
  const item = (await pool.query("INSERT INTO plaid_items(user_id,plaid_item_id,institution_name,access_token_enc) VALUES ($1,$2,'test','x') RETURNING id", [u, `i${key}`])).rows[0].id;
  const acc = (await pool.query("INSERT INTO accounts(item_id,user_id,plaid_account_id,name,type,iso_currency) VALUES ($1,$2,$3,'main','depository','EUR') RETURNING id", [item, u, `a${key}`])).rows[0].id;
  await pool.query(
    `INSERT INTO transactions(user_id,account_id,plaid_transaction_id,amount,iso_currency,posted_date,name)
     SELECT $1,$2,$3||n,10,'EUR',current_date-(n%300),'shop' FROM generate_series(1,450) n`, [u, acc, `t${key}-`]);
  await app.register(dataRoutes, { prefix: "/api" });
  const jwt = await new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setSubject(u).setExpirationTime("5m").sign(new TextEncoder().encode(config.JWT_SECRET));
  const get = async (url: string) => (await app.inject({ url: `/api${url}`, headers: { authorization: `Bearer ${jwt}` } })).json();
  const year = await get("/transactions?days=365&limit=10000") as { amount: number }[];
  step("a year of 450 transactions comes back whole", year.length === 450 && year.reduce((s, t) => s + t.amount, 0) === 4500, String(year.length));
  step("a smaller limit is still respected", (await get("/transactions?days=365&limit=20")).length === 20);
  step("no limit means 50", (await get("/transactions?days=365")).length === 50);
  await pool.query("INSERT INTO bill_overrides(user_id,name,amount,currency,frequency,next_date,automatic) VALUES ($1,'Rent',900,'EUR','MONTHLY',current_date+3,NULL),($1,'Phone',25,'EUR','MONTHLY',current_date+3,true)", [u]);
  const t7 = (await get("/bills")).totals.next7;
  step("bill totals include automatic payments and show the parts", t7.total === 925 && t7.open === 900 && t7.automatic === 25, JSON.stringify(t7));
  const other = (await pool.query("INSERT INTO users(email) VALUES ($1) RETURNING id", [`other+${key}@example.com`])).rows[0].id as string;
  try {
    const add = async (user: string) => (await pool.query("INSERT INTO alerts(user_id,type,title) VALUES ($1,'unusual_txn','x') RETURNING id", [user])).rows[0].id as string;
    const mine = await add(u), theirs = await add(other);
    const dismiss = async (id: string) => (await app.inject({ method: "POST", url: `/api/alerts/${id}/read`, headers: { authorization: `Bearer ${jwt}` } })).statusCode;
    const isRead = async (id: string) => (await pool.query("SELECT read_at IS NOT NULL AS r FROM alerts WHERE id=$1", [id])).rows[0].r as boolean;
    step("an alert can be dismissed", (await dismiss(mine)) === 200 && await isRead(mine));
    step("someone else's alert cannot", (await dismiss(theirs)) === 404 && !(await isRead(theirs)));
    step("a malformed alert id is a 404", (await dismiss("nope")) === 404);
  } finally { await pool.query("DELETE FROM users WHERE id=$1", [other]); }
} finally {
  await pool.query("DELETE FROM users WHERE id=$1", [u]);
  await app.close(); await pool.end();
}
if (failed) { console.error(`${failed} failed`); process.exit(1); }
