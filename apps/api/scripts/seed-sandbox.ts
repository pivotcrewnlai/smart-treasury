// Fill a dev user with Plaid SANDBOX test data so the dashboard has something to show.
// Run: npm -w apps/api run seed [email]   (needs migrated DB + sandbox keys; prints a login JWT)
import { SignJWT } from "jose";
import { Products } from "plaid";
import { config } from "../src/config.js";
import { pool } from "../src/db.js";
import { plaid } from "../src/lib/plaid.js";
import { encrypt } from "../src/lib/crypto.js";
import { syncItem } from "../src/services/sync.js";

if (config.PLAID_ENV !== "sandbox") throw new Error("Refusing to seed outside sandbox");
const email = process.argv[2] ?? "demo@example.com";
const u = await pool.query("INSERT INTO users(email) VALUES ($1) ON CONFLICT (email) DO UPDATE SET email=EXCLUDED.email RETURNING id", [email]);
const userId = u.rows[0].id as string;
await pool.query(
  "INSERT INTO consents(user_id,scope,policy_version) SELECT $1,'bank_link','2027-01' WHERE NOT EXISTS (SELECT 1 FROM consents WHERE user_id=$1 AND scope='bank_link' AND revoked_at IS NULL)", [userId]);

if (!(await pool.query("SELECT 1 FROM plaid_items WHERE user_id=$1", [userId])).rowCount) {
  const pt = await plaid.sandboxPublicTokenCreate({
    institution_id: "ins_109508",
    initial_products: [Products.Transactions],
    options: { override_username: "user_transactions_dynamic", webhook: config.PLAID_WEBHOOK_URL },
  });
  const ex = await plaid.itemPublicTokenExchange({ public_token: pt.data.public_token });
  const itemId = ex.data.item_id;
  const r = await pool.query(
    "INSERT INTO plaid_items(user_id,plaid_item_id,institution_id,institution_name,access_token_enc) VALUES ($1,$2,'ins_109508','First Platypus Bank',$3) RETURNING id",
    [userId, itemId, encrypt(ex.data.access_token, itemId)]);
  for (let i = 0; i < 20; i++) {
    await new Promise((res) => setTimeout(res, 3000));
    await syncItem(r.rows[0].id).catch(() => {});
    if ((await pool.query("SELECT count(*)::int n FROM transactions WHERE user_id=$1", [userId])).rows[0].n > 0) break;
  }
}
const n = (await pool.query("SELECT count(*)::int n, min(posted_date) a, max(posted_date) b FROM transactions WHERE user_id=$1", [userId])).rows[0];
console.error(`seeded ${n.n} transactions (${n.a?.toISOString?.().slice(0, 10)} to ${n.b?.toISOString?.().slice(0, 10)})`);
console.log(await new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setSubject(userId).setExpirationTime("12h").sign(new TextEncoder().encode(config.JWT_SECRET)));
await pool.end();
