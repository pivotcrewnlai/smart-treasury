// End-to-end sandbox check. Needs: API running (npm run dev:api), migrated DB, sandbox keys in env.
// Run: npm -w apps/api run e2e   (prints PASS/FAIL per step; exits 1 on any failure)
import { SignJWT } from "jose";
import { config } from "../src/config.js";
import { pool } from "../src/db.js";
import { plaid } from "../src/lib/plaid.js";
import { decrypt } from "../src/lib/crypto.js";
import { syncItem } from "../src/services/sync.js";
import { Products } from "plaid";

const API = process.env.API_URL ?? `http://localhost:${config.PORT}`;
let failed = 0;
const step = (name: string, ok: boolean, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`); if (!ok) failed++; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

if (config.PLAID_ENV !== "sandbox") throw new Error("Refusing to run outside sandbox");

// user + consent + JWT
const email = `e2e+${Date.now()}@example.com`;
const u = await pool.query("INSERT INTO users(email) VALUES ($1) RETURNING id", [email]);
const userId = u.rows[0].id as string;
await pool.query("INSERT INTO consents(user_id,scope,policy_version) VALUES ($1,'bank_link','e2e')", [userId]);
const jwt = await new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setSubject(userId).setExpirationTime("1h").sign(new TextEncoder().encode(config.JWT_SECRET));
const call = async (path: string, init: RequestInit = {}) => {
  const r = await fetch(API + path, { ...init, headers: { ...(init.body ? { "content-type": "application/json" } : {}), authorization: `Bearer ${jwt}` } });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
};

try {
  // 1. link token (real Plaid call)
  const lt = await call("/api/link/token", { method: "POST", body: "{}" });
  step("link/token created", lt.status === 200 && !!lt.body?.link_token, `status ${lt.status}`);

  // 2. simulate Link: sandbox public_token with dynamic-transaction test user (has recurring history)
  const pt = await plaid.sandboxPublicTokenCreate({
    institution_id: "ins_109508",
    initial_products: [Products.Transactions],
    options: { override_username: "user_transactions_dynamic", webhook: config.PLAID_WEBHOOK_URL },
  });
  const ex = await call("/api/link/exchange", { method: "POST", body: JSON.stringify({ public_token: pt.data.public_token, institution: { institution_id: "ins_109508", name: "First Platypus Bank" } }) });
  step("public_token exchanged", ex.status === 201, `status ${ex.status}`);
  const itemId = ex.body?.item_id as string;

  // 3. token stored encrypted, and decrypts to a real access token
  const row = (await pool.query("SELECT plaid_item_id, access_token_enc FROM plaid_items WHERE id=$1", [itemId])).rows[0];
  const plain = decrypt(row.access_token_enc, row.plaid_item_id);
  step("token encrypted at rest", !row.access_token_enc.includes("access-") && plain.startsWith("access-sandbox-"));

  // 4. initial sync (kicked off by exchange); poll, then force a sync to be deterministic
  let txns = 0;
  for (let i = 0; i < 20 && txns === 0; i++) {
    await sleep(3000);
    await syncItem(itemId).catch(() => {});
    txns = (await pool.query("SELECT count(*)::int n FROM transactions WHERE user_id=$1", [userId])).rows[0].n;
  }
  step("transactions synced", txns > 0, `${txns} rows`);
  const acc = (await call("/api/accounts")).body as unknown[];
  step("accounts synced", Array.isArray(acc) && acc.length > 0, `${acc?.length} accounts`);
  step("cursor persisted", !!(await pool.query("SELECT tx_cursor FROM plaid_items WHERE id=$1", [itemId])).rows[0].tx_cursor);

  // 5. re-sync is idempotent (no duplicate rows)
  await syncItem(itemId);
  const again = (await pool.query("SELECT count(*)::int n FROM transactions WHERE user_id=$1", [userId])).rows[0].n;
  step("re-sync idempotent", again === txns, `${txns} -> ${again}`);

  // 6. dashboard reads
  const sp = await call("/api/spending/summary?days=365");
  step("spending summary", sp.status === 200 && sp.body.length > 0, `${sp.body?.length} categories`);
  const rec = await call("/api/recurring");
  step("recurring detected", rec.status === 200 && rec.body.length > 0, `${rec.body?.length} streams (may need history; WARN only if 0)`);
  const fc = await call("/api/forecast");
  step("forecast responds", fc.status === 200 && typeof fc.body.startingCash === "number");

  // 7. re-auth path: force ITEM_LOGIN_REQUIRED, expect needs_reauth + alert
  await plaid.sandboxItemResetLogin({ access_token: plain });
  await syncItem(itemId).catch(() => {});
  const st = (await pool.query("SELECT status FROM plaid_items WHERE id=$1", [itemId])).rows[0].status;
  step("login required -> needs_reauth", st === "needs_reauth", `status ${st}`);
  const al = (await pool.query("SELECT count(*)::int n FROM alerts WHERE user_id=$1 AND type='reauth_needed'", [userId])).rows[0].n;
  step("reauth alert created", al === 1);

  // 8. unlink deletes local data
  const del = await call(`/api/items/${itemId}`, { method: "DELETE" });
  step("unlink", del.status === 204, `status ${del.status}`);
  const left = (await pool.query("SELECT count(*)::int n FROM transactions WHERE user_id=$1", [userId])).rows[0].n;
  step("data deleted on unlink", left === 0);
  const aud = (await pool.query("SELECT array_agg(action) a FROM audit_log WHERE user_id=$1", [userId])).rows[0].a as string[];
  step("audit trail written", aud?.includes("item.linked") && aud?.includes("item.unlinked"), aud?.join(","));
} catch (e) {
  const err = e as { response?: { data?: { error_code?: string; error_message?: string } }; message?: string };
  step("unexpected error", false, err.response?.data?.error_code ? `${err.response.data.error_code}: ${err.response.data.error_message}` : String(err.message));
} finally {
  await pool.query("DELETE FROM users WHERE id=$1", [userId]).catch(() => {});
  await pool.end();
}
console.log(failed ? `\n${failed} step(s) failed` : "\nAll steps passed");
process.exit(failed ? 1 : 0);
