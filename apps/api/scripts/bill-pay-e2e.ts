// Runs the real API against local Postgres: pay-by-hand records and paid matching. No bank, no network.
// Needs: migrated DB + DATABASE_URL, TOKEN_ENC_KEYS, JWT_SECRET. Run: npm -w apps/api run e2e:billpay
import { spawn } from "node:child_process";
import { SignJWT } from "jose";
import { pool } from "../src/db.js";
import { config } from "../src/config.js";
import { matchShownOrders } from "../src/services/payMatch.js";
import { evaluateAlerts } from "../src/services/alerts.js";
import { detectRecurring } from "../src/services/recurringEb.js";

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

  // A payment link: opened, then recognised by the processor's name because the bank shows no payee account.
  const l1 = await call("/pay/bill-orders", { method: "POST", body: { ...rent, amount: 12.5, billKey: "b6", method: "copy" } });
  const l2 = await call("/pay/bill-orders", { method: "POST", body: { ...rent, amount: 12.5, reference: "new", billKey: "b6", method: "link", paymentLink: "https://tikkie.me/pay/abc123" } });
  const linkRow = async () => (await pool.query("SELECT status,method,matched_by,reference FROM payment_drafts WHERE id=$1", [l1.body.id])).rows[0];
  step("opening a link turns the waiting entry into a link payment with the latest details", l2.body.reused === true && l2.body.id === l1.body.id && (await linkRow()).method === "link" && (await linkRow()).reference === "new", JSON.stringify(await linkRow()));
  const openB6 = async () => (await call("/pay/bill-orders/open")).body.orders.find((o: any) => o.bill_key === "b6");
  const waitingB6 = await openB6();
  step("opening a link marks the bill awaiting approval and keeps the link", waitingB6?.status === "awaiting_approval" && waitingB6.payment_link === "https://tikkie.me/pay/abc123", JSON.stringify(waitingB6));
  await call("/pay/bill-orders", { method: "POST", body: { ...rent, amount: 12.5, billKey: "b6", method: "copy" } });
  step("copying details afterwards does not undo that", (await openB6())?.status === "awaiting_approval" && (await openB6()).payment_link === "https://tikkie.me/pay/abc123");
  for (const bad of ["https://tikkie.me.evil.com/a", "javascript:alert(1)", undefined]) step(`link refused: ${bad}`, (await call("/pay/bill-orders", { method: "POST", body: { ...rent, billKey: "b9", method: "link", paymentLink: bad } })).status === 400);
  const other = (await pool.query("INSERT INTO users(email) VALUES ($1) RETURNING id", [`billpay-other+${Date.now()}@example.com`])).rows[0].id as string;
  const otherJwt = await new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setSubject(other).setExpirationTime("1h").sign(new TextEncoder().encode(config.JWT_SECRET));
  step("another user never sees the link", ((await (await fetch(`http://127.0.0.1:${PORT}/api/pay/bill-orders/open`, { headers: { authorization: `Bearer ${otherJwt}` } })).json()) as any).orders.length === 0);
  await pool.query("DELETE FROM users WHERE id=$1", [other]);
  const fresh = await call("/pay/bill-orders", { method: "POST", body: { ...rent, amount: 9, billKey: "b7", method: "link", paymentLink: "https://bunq.me/x" } });
  step("a new link payment starts as awaiting approval and can be cancelled", fresh.status === 201 && (await pool.query("SELECT status FROM payment_drafts WHERE id=$1", [fresh.body.id])).rows[0].status === "awaiting_approval" && (await call(`/pay/bill-orders/${fresh.body.id}/cancel`, { method: "POST" })).status === 200);
  const byHand = await call("/pay/bill-orders", { method: "POST", body: { ...rent, amount: 9, billKey: "b8", method: "link", paymentLink: "https://bunq.me/x" } });
  step("and can be closed by hand", (await call(`/pay/bill-orders/${byHand.body.id}/paid`, { method: "POST" })).status === 200);
  const old = await call("/pay/bill-orders", { method: "POST", body: { ...rent, amount: 9, billKey: "b10", method: "link", paymentLink: "https://bunq.me/x" } });
  await pool.query("UPDATE payment_drafts SET expires_at=now()-interval '1 minute' WHERE id=$1", [old.body.id]);
  step("an unpaid link expires", (await matchShownOrders(userId)).expired === 1);
  await pool.query(`INSERT INTO transactions(user_id,account_id,plaid_transaction_id,amount,iso_currency,posted_date,name,is_transfer) VALUES ($1,$2,'t-tikkie',12.5,'EUR',$3,'ABN AMRO inzake Tikkie',true)`, [userId, acct, today]);
  await matchShownOrders(userId);
  step("the Tikkie payment closes it", (await linkRow()).status === "paid" && (await linkRow()).matched_by === "link", JSON.stringify(await linkRow()));

  // Norwegian bills found in bank history: AvtaleGiro is automatic, a KID invoice is paid by hand in NOK.
  const nokAcct = (await pool.query("INSERT INTO accounts(item_id,user_id,plaid_account_id,name,type,iso_currency) VALUES ($1,$2,$3,'DNB','depository','NOK') RETURNING id", [item, userId, `eb:e2e-nok-${Date.now()}`])).rows[0].id;
  const ago = (n: number) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
  const addNok = (d: number, name: string, oa: number, ref: string, kind: string | null, iban: string | null) => pool.query(
    `INSERT INTO transactions(user_id,account_id,plaid_transaction_id,amount,iso_currency,posted_date,name,merchant_name,payee_iban,payee_reference,pay_kind,original_amount,original_currency,fx_source)
     VALUES ($1,$2,$3,$4,'EUR',$5,$6,$6,$7,$8,$9,$10,'NOK','ecb_historical')`, [userId, nokAcct, `nok-${name}-${d}`, Math.round(oa * 8.5) / 100, ago(d), name, iban, ref, kind, oa]);
  for (const [d, a] of [[92, 499], [62, 499], [32, 549]] as const) await addNok(d, "Telenor", a, "AvtaleGiro Telenor", "transfer", null);
  for (const d of [75, 45, 15]) await addNok(d, "Hafslund", 1200, "123456701123453", null, "NO9386011117947");
  await detectRecurring(userId);
  const bl = (await call("/bills?days=60")).body;
  const tel = bl.automatic.find((b: any) => b.name === "Telenor"), haf = bl.bills.find((b: any) => b.name === "Hafslund");
  step("AvtaleGiro is listed as automatic only, past due and with its price rise in NOK", tel?.automaticWhy === "avtalegiro" && tel.overdue && tel.currency === "NOK" && tel.priceChange?.from === 499 && tel.priceChange.to === 549 && !bl.bills.some((b: any) => b.name === "Telenor"), JSON.stringify(tel));
  step("the KID invoice is open, in NOK, with its booked euro value in the totals", haf?.automatic === false && haf.currency === "NOK" && haf.amount === 1200 && haf.amountBase === 102, JSON.stringify(haf));
  const hp = (await call("/pay/bill-preview", { method: "POST", body: { detected: true, name: haf.name, amount: haf.amount, currency: haf.currency, iban: haf.payeeIban, reference: haf.payeeReference } })).body;
  step("its drawer shows account, KID and the NOK amount", hp.kind === "nok" && hp.account === "8601.11.17947" && hp.kid?.ok === true && hp.amount === 1200, JSON.stringify(hp));
  const edit = (body: object) => call(`/bills/${encodeURIComponent(haf.id)}`, { method: "PATCH", body });
  step("a Norwegian account number can be typed instead of an IBAN", (await edit({ payeeIban: "1234.56.78903" })).status === 200 && (await edit({ payeeIban: "1234.56.78904" })).status === 400);
  const typed = async () => (await call("/bills?days=60")).body.bills.find((b: any) => b.name === "Hafslund");
  step("the typed account is stored as an IBAN and the amount stays detected", /^NO\d{2}12345678903$/.test((await typed()).payeeIban) && (await typed()).edited === false);
  await edit({ amount: 1300 });
  step("a typed amount on a NOK bill is in NOK", (await typed()).amount === 1300 && (await typed()).currency === "NOK");
  step("another currency is refused", (await edit({ amount: 10, currency: "USD" })).status === 400);

  // Price increases: one alert per rise, in the currency the bank booked.
  for (const [d, a] of [[125, 100], [95, 100], [65, 100], [35, 100], [5, 110]] as const) await addNok(d, "Altibox", a, "AvtaleGiro Altibox", "transfer", null);
  const addEur = (d: number, name: string, eur: number, usd: number) => pool.query(
    `INSERT INTO transactions(user_id,account_id,plaid_transaction_id,amount,iso_currency,posted_date,name,merchant_name,pay_kind,original_amount,original_currency,fx_source)
     VALUES ($1,$2,$3,$4,'EUR',$5,$6,$6,'card',$7,'USD','ecb_historical')`, [userId, nokAcct, `usd-${name}-${d}`, eur, ago(d), name, usd]);
  for (const [d, e] of [[95, 9], [65, 9], [35, 9], [5, 9.9]] as const) await addEur(d, "Dollar app", e, 10); // only the exchange rate moved
  for (const d of [95, 65, 35]) await addNok(d, "Hidden gym", 200, "AvtaleGiro", "transfer", null);
  await addNok(5, "Hidden gym", 260, "AvtaleGiro", "transfer", null);
  await detectRecurring(userId);
  const gym = (await call("/bills?days=60")).body.automatic.find((b: any) => b.name === "Hidden gym");
  await call(`/bills/${encodeURIComponent(gym.id)}`, { method: "PATCH", body: { hidden: true } });
  const priceAlerts = async () => ((await call("/alerts")).body as any[]).filter((a) => a.type === "price_increase");
  await evaluateAlerts(userId);
  const pa = await priceAlerts();
  step("one price alert, with old, new and yearly cost in NOK; none for exchange-rate moves or hidden bills", pa.length === 1 && pa[0].title === "Price increase: Altibox" && pa[0].body === "Was 100.00 NOK, now 110.00 NOK (+10%). That is about 120.00 NOK more a year.", JSON.stringify(pa));
  await detectRecurring(userId); await evaluateAlerts(userId);
  step("the next sync does not repeat it", (await priceAlerts()).length === 1);
  const flags = (await call("/bills?days=60")).body.automatic as any[];
  step("the bills list flags the same rise and not the exchange rate", flags.find((b) => b.name === "Altibox")?.priceChange?.to === 110 && flags.find((b) => b.name === "Dollar app")?.priceChange === null, JSON.stringify(flags.map((b) => [b.name, b.priceChange])));

  // A bill whose amount varies (energy, water) gives no price alerts.
  const mark = (id: string, body: object) => call(`/bills/${encodeURIComponent(id)}`, { method: "PATCH", body });
  const find = async (name: string) => ((await call("/bills?days=60")).body.automatic as any[]).find((b) => b.name === name);
  const fiber = await find("Altibox");
  step("marking a bill as varying is saved", (await mark(fiber.id, { variableAmount: true })).status === 200 && (await find("Altibox")).variableAmount === true);
  step("its price flag and open price alert go away, other alerts stay", (await find("Altibox")).priceChange === null && (await priceAlerts()).every((a) => a.read_at !== null), JSON.stringify(await priceAlerts()));
  for (const d of [95, 65, 35]) await addNok(d, "Tibber", 300, "AvtaleGiro", "transfer", null);
  await addNok(5, "Tibber", 360, "AvtaleGiro", "transfer", null);
  await detectRecurring(userId);
  const power = await find("Tibber");
  await mark(power.id, { variableAmount: true });
  await evaluateAlerts(userId);
  step("no alert for a varying bill", !(await priceAlerts()).some((a) => /Tibber/.test(a.title)));
  await mark(power.id, { automatic: true });
  step("another edit keeps the mark", (await find("Tibber")).variableAmount === true);
  await mark(power.id, { variableAmount: false });
  await evaluateAlerts(userId);
  step("unmarked, it is watched again", (await priceAlerts()).some((a) => /Tibber/.test(a.title) && a.read_at === null) && (await find("Tibber")).priceChange?.to === 360);
  step("only true, false or null is accepted", (await mark(power.id, { variableAmount: "yes" })).status === 400);
  const mb = (await call("/bills", { method: "POST", body: { name: "Water", amount: 30, currency: "EUR", frequency: "MONTHLY", nextDate: ago(-5) } })).body.id;
  step("a bill added by hand can be marked too", (await mark(mb, { variableAmount: true })).status === 200 && (await call("/bills?days=60")).body.bills.find((b: any) => b.id === mb)?.variableAmount === true);
  await pool.query("DELETE FROM users WHERE id=$1", [userId]);
} finally { api.kill(); await pool.end(); }
console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED");
process.exit(failed ? 1 : 0);
