// Runs the real API against local Postgres: pay-by-hand records and paid matching. No bank, no network.
// Needs: migrated DB + DATABASE_URL, TOKEN_ENC_KEYS, JWT_SECRET. Run: npm -w apps/api run e2e:billpay
import { spawn } from "node:child_process";
import { SignJWT } from "jose";
import { pool } from "../src/db.js";
import { config } from "../src/config.js";
import { matchShownOrders } from "../src/services/payMatch.js";

const PORT = Number(process.env.BILLPAY_E2E_PORT ?? 8922);
const api = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], { env: { ...process.env, PORT: String(PORT), ENABLE_SCHEDULER: "false" }, stdio: ["ignore", "ignore", "inherit"] });
let failed = 0;
const step = (n: string, ok: boolean, d = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${ok ? "" : "  " + d}`); if (!ok) failed++; };
try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://127.0.0.1:${PORT}/healthz`)).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 250)); }
  const userId = (await pool.query("INSERT INTO users(email) VALUES ($1) RETURNING id", [`billpay+${Date.now()}@example.com`])).rows[0].id as string;
  const jwt = await new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setSubject(userId).setExpirationTime("1h").sign(new TextEncoder().encode(config.JWT_SECRET));
  const call = async (path: string, init: { method?: string; body?: object } = {}) => {
    const r = await fetch(`http://127.0.0.1:${PORT}/api${path}`, { method: init.method ?? "GET", headers: { authorization: `Bearer ${jwt}`, ...(init.body ? { "content-type": "application/json" } : {}) }, body: init.body ? JSON.stringify(init.body) : undefined });
    return { status: r.status, body: (r.status === 204 ? null : await r.json().catch(() => null)) as any };
  };
  const rent = { name: "Landlord BV", amount: 850, currency: "EUR", iban: "NL91 ABNA 0417 1643 00", reference: "Rent Jan" };

  const pv = await call("/pay/bill-preview", { method: "POST", body: rent });
  step("EUR preview has an EPC payload", pv.status === 200 && pv.body.epc?.startsWith("BCD\n002\n1\nSCT\n") && pv.body.epc.includes("EUR850.00"), JSON.stringify(pv.body));
  step("EUR preview without IBAN warns and has no QR", (await call("/pay/bill-preview", { method: "POST", body: { ...rent, iban: null } })).body.epc === null);
  const det = await call("/pay/bill-preview", { method: "POST", body: { ...rent, iban: null, detected: true } });
  step("a detected bill without IBAN explains card and direct debit", /card and direct-debit/i.test(det.body.warnings[0] ?? ""), JSON.stringify(det.body.warnings));
  step("a hand-added bill without IBAN asks for the IBAN", /Add the payee's IBAN/.test((await call("/pay/bill-preview", { method: "POST", body: { ...rent, iban: null } })).body.warnings[0] ?? ""));
  step("IBAN typo is refused", (await call("/pay/bill-preview", { method: "POST", body: { ...rent, iban: "NL91ABNA0417164301" } })).status === 400);
  const nok = await call("/pay/bill-preview", { method: "POST", body: { name: "Fjordkraft", amount: 1200, currency: "NOK", iban: "NO9386011117947", reference: "123456701123453" } });
  step("NOK preview formats the account and checks the KID", nok.body.account === "8601.11.17947" && nok.body.kid?.ok === true && nok.body.kid.method === "MOD10" && nok.body.epc === null, JSON.stringify(nok.body));
  const badKid = await call("/pay/bill-preview", { method: "POST", body: { name: "Fjordkraft", amount: 1200, currency: "NOK", iban: "NO9386011117947", reference: "123456701123450" } });
  step("a KID that fails both checksums is a warning, not an error", badKid.status === 200 && badKid.body.kid.ok === false && badKid.body.warnings.length > 0);
  step("amount with 3 decimals is refused", (await call("/pay/bill-preview", { method: "POST", body: { ...rent, amount: 1.234 } })).status === 400);

  step("QR for a NOK bill is refused", (await call("/pay/bill-orders", { method: "POST", body: { ...rent, currency: "NOK", billKey: "b1", method: "qr" } })).status === 422);
  const o1 = await call("/pay/bill-orders", { method: "POST", body: { ...rent, billKey: "b1", method: "qr" } });
  step("QR use is recorded", o1.status === 201 && !!o1.body.id, JSON.stringify(o1.body));
  const o1b = await call("/pay/bill-orders", { method: "POST", body: { ...rent, billKey: "b1", method: "copy" } });
  step("using the same bill again reuses the record", o1b.body.reused === true && o1b.body.id === o1.body.id);
  const o2 = await call("/pay/bill-orders", { method: "POST", body: { name: "Fjordkraft", amount: 1200, currency: "NOK", iban: "NO9386011117947", reference: "123456701123453", billKey: "b2", method: "copy" } });
  step("a NOK copy is recorded", o2.status === 201);
  const log = await call("/pay/drafts");
  step("both show in the payment log with status shown and no full IBAN", log.body.length === 2 && log.body.every((x: any) => x.status === "shown" && !("iban" in x) && x.iban_last4), JSON.stringify(log.body).slice(0, 200));
  const sw = await call("/pay/settings");
  step("recording a hand payment does not turn payments on", sw.body.enabled === false && sw.body.providerConnected === false);

  // Matching: an account, a transaction for the rent (by IBAN) and one for the NOK bill (converted, matched by name).
  const item = (await pool.query("INSERT INTO plaid_items(user_id,plaid_item_id,access_token_enc,provider) VALUES ($1,$2,'x','enable_banking') RETURNING id", [userId, `e2e-${Date.now()}`])).rows[0].id;
  const acct = (await pool.query("INSERT INTO accounts(item_id,user_id,plaid_account_id,name,type) VALUES ($1,$2,$3,'Main','depository') RETURNING id", [item, userId, `e2e-a-${Date.now()}`])).rows[0].id;
  const today = new Date().toISOString().slice(0, 10);
  const addTx = (ref: string, amount: number, name: string, extra: { iban?: string; oa?: number; oc?: string } = {}) => pool.query(
    `INSERT INTO transactions(user_id,account_id,plaid_transaction_id,amount,iso_currency,posted_date,name,payee_iban,original_amount,original_currency) VALUES ($1,$2,$3,$4,'EUR',$5,$6,$7,$8,$9)`,
    [userId, acct, ref, amount, today, name, extra.iban ?? null, extra.oa ?? null, extra.oc ?? null]);
  await addTx("t-wrong", 849.99, "Landlord BV", { iban: "NL91ABNA0417164300" });
  let m = await matchShownOrders(userId);
  step("a payment with a different amount does not close anything", m.matched === 0);
  await addTx("t-rent", 850, "Landlord BV", { iban: "NL91ABNA0417164300" });
  await addTx("t-nok", 103.5, "Fjordkraft AS", { oa: 1200, oc: "NOK" });
  m = await matchShownOrders(userId);
  const after = await call("/pay/drafts");
  const byBill = Object.fromEntries((await pool.query("SELECT bill_key,status,matched_by FROM payment_drafts WHERE user_id=$1", [userId])).rows.map((r) => [r.bill_key, r]));
  step("both orders are closed as paid", m.matched === 2 && byBill.b1.status === "paid" && byBill.b2.status === "paid", JSON.stringify([m, byBill]));
  step("matched by IBAN and by name", byBill.b1.matched_by === "iban" && byBill.b2.matched_by === "name");
  step("the log shows them as paid", after.body.every((x: any) => x.status === "paid"));
  step("running it again changes nothing", (await matchShownOrders(userId)).matched === 0);

  const o3 = await call("/pay/bill-orders", { method: "POST", body: { ...rent, amount: 20, billKey: "b3", method: "copy" } });
  step("\"I paid it\" closes a record by hand", (await call(`/pay/bill-orders/${o3.body.id}/paid`, { method: "POST" })).status === 200);
  const o4 = await call("/pay/bill-orders", { method: "POST", body: { ...rent, amount: 30, billKey: "b4", method: "copy" } });
  step("cancel closes a record", (await call(`/pay/bill-orders/${o4.body.id}/cancel`, { method: "POST" })).status === 200 && (await call(`/pay/bill-orders/${o4.body.id}/cancel`, { method: "POST" })).status === 404);
  const o5 = await call("/pay/bill-orders", { method: "POST", body: { ...rent, amount: 40, billKey: "b5", method: "copy" } });
  await pool.query("UPDATE payment_drafts SET expires_at=now()-interval '1 minute' WHERE id=$1", [o5.body.id]);
  m = await matchShownOrders(userId);
  step("an old unmatched record expires", m.expired === 1 && (await call("/pay/bill-orders/open")).body.orders.length === 0);
  await pool.query("DELETE FROM users WHERE id=$1", [userId]);
} finally { api.kill(); await pool.end(); }
console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED");
process.exit(failed ? 1 : 0);
