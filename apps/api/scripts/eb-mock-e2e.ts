// Offline end-to-end check of the Enable Banking integration against a local mock of its API (no credentials needed).
// Spawns the real API server pointed at the mock, drives connect -> callback -> sync -> re-auth, and asserts results.
// Needs: migrated local Postgres + DATABASE_URL, TOKEN_ENC_KEYS, JWT_SECRET in env.   Run: npm -w apps/api run e2e:eb
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { generateKeyPairSync } from "node:crypto";
import { SignJWT, importSPKI, jwtVerify } from "jose";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pubPem = publicKey.export({ type: "spki", format: "pem" }) as string;
const privPem = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
const APP_ID = "11111111-2222-3333-4444-555555555555";
const MOCK = 9911, API_PORT = Number(process.env.EB_E2E_API_PORT ?? 8911);

// ---- mock Enable Banking ----
const day = (n: number) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const txns: unknown[] = [];
for (let m = 0; m < 5; m++) {
  const o = m * 30 + 3;
  txns.push({ entry_reference: `nf${m}`, transaction_amount: { currency: "EUR", amount: "13.99" }, credit_debit_indicator: "DBIT", status: "BOOK", booking_date: day(o), creditor: { name: "Netflix.com" }, creditor_account: { iban: "NL91 ABNA 0417 1643 00" }, reference_number: "NF-REF", remittance_information: ["NETFLIX"] });
  txns.push({ entry_reference: `sal${m}`, transaction_amount: { currency: "EUR", amount: "2500.00" }, credit_debit_indicator: "CRDT", status: "BOOK", booking_date: day(o + 2), debtor: { name: "Acme BV" }, remittance_information: ["Salaris"] });
  txns.push({ entry_reference: `ah${m}a`, transaction_amount: { currency: "EUR", amount: String(20 + m * 17) }, credit_debit_indicator: "DBIT", status: "BOOK", booking_date: day(o + 5), creditor: { name: "Albert Heijn 1234" } });
  txns.push({ transaction_id: null, entry_reference: null, transaction_amount: { currency: "EUR", amount: "8.50" }, credit_debit_indicator: "DBIT", status: "BOOK", booking_date: day([9, 21, 40, 47, 83][m]!), creditor: { name: `Cafe ${m}` }, remittance_information: ["Coffee"] });
}
txns.push({ entry_reference: "tr1", transaction_amount: { currency: "EUR", amount: "300.00" }, credit_debit_indicator: "DBIT", status: "BOOK", booking_date: day(4), creditor: { name: "Own savings" }, remittance_information: ["Overboeking eigen rekening"] });
txns.push({ entry_reference: "pend", transaction_amount: { currency: "EUR", amount: "99.00" }, credit_debit_indicator: "DBIT", status: "PDNG", booking_date: day(0), creditor: { name: "Pending shop" } });
// Foreign-currency cases: same-day USD pair (rate cache), a plausible bank rate, an implausible one, a rate outage, and an EUR entry that merely carries an instructed foreign amount.
const fxT = (id: string, cur: string, amt: string, off: number, extra: object = {}) =>
  ({ entry_reference: id, transaction_amount: { currency: cur, amount: amt }, credit_debit_indicator: "DBIT", status: "BOOK", booking_date: day(off), creditor: { name: `Shop ${id}` }, remittance_information: [id], ...extra });
txns.push(fxT("usd1", "USD", "100.00", 6), fxT("usd2", "USD", "10.05", 6));
txns.push(fxT("gbp1", "GBP", "50.00", 7, { exchange_rate: { unit_currency: "GBP", exchange_rate: "1.15", rate_type: "SPOT" } }));
txns.push(fxT("sek1", "SEK", "100.00", 8, { exchange_rate: { unit_currency: "SEK", exchange_rate: "1.15" } }));
txns.push(fxT("chf1", "CHF", "20.00", 9));
txns.push(fxT("eur-instr", "EUR", "42.00", 10, { exchange_rate: { unit_currency: "USD", exchange_rate: "0.93", instructed_amount: { currency: "USD", amount: "45.16" } } }));
const FX_RATES: Record<string, string> = { USD: "0.9", GBP: "1.17", SEK: "0.09", CHF: "1.05" }; // EUR per 1 unit
let fxDown = true; const fxCalls: string[] = [];
const account = { uid: "acc-uid-1", identification_hash: `hash-${Date.now()}`, account_id: { iban: "NL91ABNA0417164300" } };
const seen: { path: string; psu: Record<string, string> }[] = [];
let rate429 = false;
let sessionStatus = "AUTHORIZED", sessionSeq = 0, authFailures = 0, txnCalls = 0;
const pubKey = await importSPKI(pubPem, "RS256");

const mock = createServer(async (req, res) => {
  const url = new URL(req.url!, "http://x");
  const send = (code: number, body: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  if (url.pathname.startsWith("/fx/")) { // mock Frankfurter: no auth, answers with the previous day to mimic a weekend fallback
    const base = url.searchParams.get("base")!;
    fxCalls.push(`${url.pathname.slice(4)}:${base}`);
    if (base === "CHF" && fxDown) return send(500, { message: "down" });
    const d = url.pathname.slice(4);
    return send(200, { base, date: d === "latest" ? day(0) : new Date(Date.parse(d) - 864e5).toISOString().slice(0, 10), rates: { EUR: Number(FX_RATES[base]) } });
  }
  try {
    const { payload, protectedHeader } = await jwtVerify((req.headers.authorization ?? "").replace("Bearer ", ""), pubKey, { algorithms: ["RS256"], issuer: "enablebanking.com", audience: "api.enablebanking.com" });
    if (protectedHeader.kid !== APP_ID || !payload.exp) throw new Error("bad jwt");
  } catch { authFailures++; return send(401, { error: "UNAUTHORIZED_ACCESS" }); }
  let body = ""; for await (const c of req) body += c;
  const p = url.pathname;
  const psuSeen = Object.fromEntries(Object.entries(req.headers).filter(([k]) => k.startsWith("psu-")).map(([k, v]) => [k, String(v)]));
  if (/\/(details|balances|transactions)$/.test(p)) seen.push({ path: p.split("/").pop()!, psu: psuSeen });
  if (rate429 && /\/(balances|transactions)$/.test(p)) return send(429, { error: "ASPSP_RATE_LIMIT_EXCEEDED", message: "Too many requests" });
  if (p === "/aspsps") return send(200, { aspsps: [{ name: "bunq", country: "NL" }, { name: "Revolut", country: "NL" }] });
  if (p === "/auth") { const j = JSON.parse(body); return send(j.aspsp?.name && j.state && j.redirect_url && j.psu_type === "personal" ? 200 : 422, { url: "https://bank.example/auth", authorization_id: "a1" }); }
  if (p === "/sessions" && req.method === "POST" && JSON.parse(body).code === "bad-code") return send(400, { error: "WRONG_AUTHORIZATION_CODE", message: "Wrong authorization code provided" });
  if (p === "/sessions" && req.method === "POST") return send(200, { session_id: `sess-${Date.now()}-${++sessionSeq}`, accounts: [{ account_id: account.account_id, cash_account_type: "CACC", currency: "EUR" }], aspsp: { name: "bunq", country: "NL" }, access: { valid_until: new Date(Date.now() + 179 * 864e5).toISOString() } });
  if (p.startsWith("/sessions/") && req.method === "GET") return sessionStatus === "AUTHORIZED" ? send(200, { status: "AUTHORIZED", accounts: [account.uid], accounts_data: [{ uid: account.uid, identification_hash: account.identification_hash, identification_hashes: [account.identification_hash] }], aspsp: { name: "bunq", country: "NL" } }) : send(403, { error: "EXPIRED_SESSION" });
  if (p.startsWith("/sessions/") && req.method === "DELETE") return send(200, { message: "OK" });
  if (p.endsWith("/details")) return send(200, { name: "bunq Main", cash_account_type: "CACC", currency: "EUR", account_id: account.account_id });
  if (p.endsWith("/balances")) return send(200, { balances: [{ name: "Booked", balance_amount: { currency: "EUR", amount: "1234.56" }, balance_type: "CLBD" }, { name: "Available", balance_amount: { currency: "EUR", amount: "1200.00" }, balance_type: "ITAV" }] });
  if (p.endsWith("/transactions")) {
    txnCalls++;
    const from = url.searchParams.get("date_from");
    const all = (txns as { booking_date: string }[]).filter((t) => !from || t.booking_date >= from);
    const page = Number(url.searchParams.get("continuation_key") ?? 0);
    const slice = all.slice(page * 20, page * 20 + 20);
    return send(200, { transactions: slice, continuation_key: (page + 1) * 20 < all.length ? String(page + 1) : null });
  }
  send(404, { error: "NOT_FOUND" });
});
await new Promise<void>((r) => mock.listen(MOCK, r));

// ---- real API under test ----
const env = { ...process.env, PORT: String(API_PORT), ENABLE_BANKING_API_URL: `http://localhost:${MOCK}`, ENABLE_BANKING_APP_ID: APP_ID,
  ENABLE_BANKING_PRIVATE_KEY: Buffer.from(privPem).toString("base64"), ENABLE_BANKING_REDIRECT_URL: "https://app.example/", PLAID_CLIENT_ID: "", PLAID_SECRET: "", ENABLE_SCHEDULER: "false", FX_API_URL: `http://localhost:${MOCK}/fx`, BASE_CURRENCY: "EUR" };
Object.assign(process.env, env); // the script also runs syncItem in-process, so it needs the same provider settings
const api = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], { env, stdio: ["ignore", process.env.EB_E2E_VERBOSE ? "inherit" : "ignore", "inherit"] });
let failed = 0;
const step = (n: string, ok: boolean, x = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); if (!ok) failed++; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const { pool } = await import("../src/db.js");
const { config } = await import("../src/config.js");
try {
  for (let i = 0; i < 40; i++) { try { if ((await fetch(`http://localhost:${API_PORT}/healthz`)).ok) break; } catch { /* starting */ } await sleep(500); }
  await pool.query("DELETE FROM fx_rates"); // start from an empty rate cache so the mock's rates are the ones used
  const u = await pool.query("INSERT INTO users(email) VALUES ($1) RETURNING id", [`eb+${Date.now()}@example.com`]);
  const userId = u.rows[0].id as string;
  const key = new TextEncoder().encode(config.JWT_SECRET);
  const jwt = await new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setSubject(userId).setExpirationTime("1h").sign(key);
  const call = async (path: string, init: RequestInit = {}, token = jwt) => {
    const r = await fetch(`http://localhost:${API_PORT}${path}`, { ...init, headers: { ...(init.body ? { "content-type": "application/json" } : {}), authorization: `Bearer ${token}`, ...(init.headers as Record<string, string> | undefined) } });
    const t = await r.text(); return { status: r.status, body: t ? JSON.parse(t) : null };
  };
  const post = (p: string, b: unknown) => call(p, { method: "POST", body: JSON.stringify(b) });

  step("providers: enable_banking on, plaid off", JSON.stringify((await call("/api/providers")).body) === '{"plaid":false,"enable_banking":true}');
  const banks = await call("/api/eb/banks?country=nl");
  step("bank list includes bunq and Revolut", banks.status === 200 && banks.body.some((b: { name: string }) => b.name === "bunq") && banks.body.some((b: { name: string }) => b.name === "Revolut"));
  step("auth requires consent", (await post("/api/eb/auth", { name: "bunq", country: "NL" })).status === 403);
  await pool.query("INSERT INTO consents(user_id,scope,policy_version) VALUES ($1,'bank_link','e2e')", [userId]);
  const auth = await post("/api/eb/auth", { name: "bunq", country: "NL" });
  step("auth returns bank redirect url", auth.status === 200 && auth.body.url === "https://bank.example/auth");
  step("callback rejects forged state", (await post("/api/eb/callback", { code: "c", state: "garbage" })).status === 400);
  const otherJwt = await new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setSubject("00000000-0000-0000-0000-000000000000").setExpirationTime("1h").sign(key);
  const state = await new SignJWT({ n: "bunq", c: "NL" }).setProtectedHeader({ alg: "HS256" }).setSubject(userId).setAudience("eb-auth").setExpirationTime("15m").sign(key);
  step("callback rejects another user's state", (await call("/api/eb/callback", { method: "POST", body: JSON.stringify({ code: "c", state }) }, otherJwt)).status === 400);
  const cb = await post("/api/eb/callback", { code: "the-code", state });
  const bad = await post("/api/eb/callback", { code: "bad-code", state });
  step("bank/provider error is reported with its code, not a blind 500", bad.status === 502 && bad.body.code === "WRONG_AUTHORIZATION_CODE", JSON.stringify(bad));
  const dup = await post("/api/eb/callback", { code: "the-code", state });
  step("double submit of the same code returns the same result", dup.status === 201 && dup.body.item_id === cb.body.item_id);
  step("callback creates connection", cb.status === 201 && cb.body.accounts === 1, JSON.stringify(cb));
  const itemId = cb.body.item_id as string;

  const item = (await pool.query("SELECT access_token_enc, provider, consent_expires_at FROM plaid_items WHERE id=$1", [itemId])).rows[0];
  step("session id stored encrypted", item.provider === "enable_banking" && !item.access_token_enc.includes("sess-") && item.access_token_enc.startsWith("v1."));
  const accts = (await call("/api/accounts")).body;
  step("account synced with EUR balance", accts.length === 1 && Number(accts[0].current_balance) === 1234.56 && Number(accts[0].available_balance) === 1200 && accts[0].name === "bunq Main");
  const rows = (await pool.query("SELECT amount::float a, category_primary c, is_transfer t, name FROM transactions WHERE user_id=$1 ORDER BY posted_date", [userId])).rows;
  step("booked transactions stored, pending skipped", rows.length === 5 * 4 + 1 + 6, `${rows.length} rows (paged over ${txnCalls} calls)`);
  step("sign convention: debit positive, credit negative", rows.some((r) => r.name === "Acme BV" && r.a === -2500) && rows.some((r) => r.name === "Netflix.com" && r.a === 13.99));
  step("categories: groceries, income, entertainment", rows.some((r) => r.c === "GROCERIES") && rows.some((r) => r.c === "INCOME") && rows.some((r) => r.c === "ENTERTAINMENT"));
  step("own-account transfer flagged", rows.some((r) => r.t && /savings/i.test(r.name)));
  // ---- multi-currency normalization
  const fxRows = (await pool.query("SELECT plaid_transaction_id id, amount::text a, iso_currency c, original_amount::text oa, original_currency oc, fx_rate::text r, fx_source s FROM transactions WHERE user_id=$1 AND original_currency IS DISTINCT FROM 'EUR' OR (user_id=$1 AND plaid_transaction_id LIKE '%eur-instr')", [userId])).rows;
  const fx = (id: string) => fxRows.find((r) => r.id.endsWith(`:${id}`));
  const usd1 = fx("usd1"), usd2 = fx("usd2");
  step("foreign amount converted with the booking-date ECB rate; original kept", usd1?.a === "90.00" && usd1.c === "EUR" && usd1.oa === "100.0000" && usd1.oc === "USD" && usd1.s === "ecb_historical" && usd1.r === "0.90000000", JSON.stringify(usd1));
  step("rounding is exact (10.05 x 0.9 = 9.045 -> 9.05)", usd2?.a === "9.05", JSON.stringify(usd2));
  step("same-day rate is fetched once and cached", fxCalls.filter((c) => c.endsWith(":USD")).length === 1, JSON.stringify(fxCalls));
  step("plausible bank rate is used", fx("gbp1")?.a === "57.50" && fx("gbp1")?.s === "bank_provided", JSON.stringify(fx("gbp1")));
  step("implausible bank rate is ignored in favour of the ECB rate", fx("sek1")?.a === "9.00" && fx("sek1")?.s === "ecb_historical", JSON.stringify(fx("sek1")));
  step("rate outage keeps the row as pending with original figures", fx("chf1")?.s === "pending" && fx("chf1")?.a === "20.00" && fx("chf1")?.c === "CHF", JSON.stringify(fx("chf1")));
  const eurI = fx("eur-instr");
  step("EUR entry with instructed foreign amount is taken as is", eurI?.a === "42.00" && eurI.s === "native" && eurI.r === "1.00000000", JSON.stringify(eurI));
  const rec = (await call("/api/recurring")).body as { description: string; kind: string; frequency: string }[];
  step("recurring: Netflix outflow + salary inflow detected", rec.some((r) => /netflix/i.test(r.description) && r.kind === "outflow" && r.frequency === "MONTHLY") && rec.some((r) => /acme/i.test(r.description) && r.kind === "inflow"), JSON.stringify(rec.map((r) => r.description)));
  step("recurring: groceries/cafes not flagged", !rec.some((r) => /albert|cafe/i.test(r.description)));
  // Bills view: detected bill listed, edits stick across a re-detect, manual bill, hide/restore, validation.
  type B = { id: string; name: string; amount: number; edited: boolean; hidden: boolean; source: string };
  // Netflix was paid 3 days ago in the mock, so the API lists it under "paid" (done for now); the helper folds it back in for the edit checks below.
  const billsRaw = async () => (await call("/api/bills?days=90")).body as { bills: B[]; paid: B[]; hidden: B[]; totals: { next30: { total: number } } };
  const bills = async () => { const r = await billsRaw(); return { ...r, bills: [...r.bills, ...r.paid] }; };
  const raw0 = await billsRaw();
  step("bills: a bill paid 3 days ago is under Paid recently, not Upcoming", !raw0.bills.some((b) => /netflix/i.test(b.name)) && raw0.paid.some((b) => /netflix/i.test(b.name)), JSON.stringify(raw0.paid.map((b) => b.name)));
  const b0 = await bills();
  const nf = b0.bills.find((b) => /netflix/i.test(b.name));
  step("bills: detected Netflix listed in EUR with a 30-day total", !!nf && nf.amount === 13.99 && b0.totals.next30.total >= 13.99, JSON.stringify(nf));
  const nfx = nf as unknown as { payeeIban: string | null; payeeReference: string | null; lastPaid: string | null };
  step("bills: payee IBAN and reference come from the bank's transactions, last payment date shown", nfx.payeeIban === "NL91ABNA0417164300" && nfx.payeeReference === "NF-REF" && !!nfx.lastPaid, JSON.stringify(nfx));
  const pi = await call(`/api/bills/${encodeURIComponent(nf!.id)}`, { method: "PATCH", body: JSON.stringify({ payeeIban: "DE89 3704 0044 0532 0130 00" }) });
  const piBad = await call(`/api/bills/${encodeURIComponent(nf!.id)}`, { method: "PATCH", body: JSON.stringify({ payeeIban: "not an iban" }) });
  step("bills: typed IBAN is saved and a bad one is rejected", pi.status === 200 && piBad.status === 400 && ((await bills()).bills.find((b) => b.id === nf!.id) as unknown as { payeeIban: string }).payeeIban === "DE89370400440532013000");
  await call(`/api/bills/${encodeURIComponent(nf!.id)}`, { method: "PATCH", body: JSON.stringify({ payeeIban: null }) });
  const p1 = await call(`/api/bills/${encodeURIComponent(nf!.id)}`, { method: "PATCH", body: JSON.stringify({ amount: 17.5 }) });
  await pool.query("UPDATE recurring_streams SET average_amount=13.99 WHERE user_id=$1", [userId]); // what a re-detect does
  const nf1 = (await bills()).bills.find((b) => b.id === nf!.id);
  step("bills: a fixed amount survives re-detection", p1.status === 200 && nf1?.amount === 17.5 && nf1.edited);
  await call(`/api/bills/${encodeURIComponent(nf!.id)}`, { method: "PATCH", body: JSON.stringify({ amount: null }) });
  step("bills: clearing the fix restores the detected amount", (await bills()).bills.find((b) => b.id === nf!.id)?.amount === 13.99);
  const mk = await call("/api/bills", { method: "POST", body: JSON.stringify({ name: "Rent", amount: 900, frequency: "MONTHLY", nextDate: day(10) }) });
  const rent = (await bills()).bills.find((b) => b.name === "Rent");
  step("bills: manual bill added and rolled into the future", mk.status === 201 && rent?.source === "manual" && rent.amount === 900);
  step("bills: invalid manual bill rejected", (await call("/api/bills", { method: "POST", body: JSON.stringify({ name: "x", amount: -5, frequency: "MONTHLY", nextDate: "soon" }) })).status === 400);
  await call(`/api/bills/${encodeURIComponent(nf!.id)}`, { method: "PATCH", body: JSON.stringify({ hidden: true }) });
  const b3 = await bills();
  step("bills: hidden bill leaves the list and totals, and can be restored", !b3.bills.some((b) => b.id === nf!.id) && b3.hidden.some((b) => b.id === nf!.id));
  await call(`/api/bills/${encodeURIComponent(nf!.id)}`, { method: "PATCH", body: JSON.stringify({ hidden: false }) });
  step("bills: restore brings it back", (await bills()).bills.some((b) => b.id === nf!.id));
  const delM = await call(`/api/bills/${encodeURIComponent(rent!.id)}`, { method: "DELETE" });
  step("bills: manual bill can be deleted, detected cannot", delM.status === 204 && (await call(`/api/bills/${encodeURIComponent(nf!.id)}`, { method: "DELETE" })).status === 400);
  const fc = (await call("/api/forecast")).body as { startingCash: number; timeline: { description: string }[] };
  step("forecast: includes the bills and EUR starting cash", typeof fc.startingCash === "number" && fc.timeline.some((t) => /netflix/i.test(t.description)), JSON.stringify(fc).slice(0, 160));
  const fc2 = (await call("/api/forecast")).body as { series: { certain: number; realistic: number }[]; everydayPerDay: number; lowestRealistic: { amount: number } };
  const last = fc2.series[fc2.series.length - 1]!;
  step("cash flow: 31 daily points, everyday spending from groceries/cafes only (not Netflix or transfers)", fc2.series.length === 31 && fc2.everydayPerDay > 0 && fc2.everydayPerDay < 5, `${fc2.everydayPerDay}/day`);
  step("cash flow: realistic line ends below the certain line", last.realistic < last.certain && fc2.lowestRealistic.amount <= last.realistic);
  const ov = (await call("/api/spending/overview?days=180")).body;
  step("spending overview computes from EB data", ov.spend > 0 && ov.income > 0 && !ov.categories.some((c: { category: string }) => /TRANSFER/.test(c.category)));

  const { syncItem } = await import("../src/services/sync.js");
  await syncItem(itemId).catch((e) => console.error("in-process sync error:", e?.message, e?.stack?.split("\n").slice(0, 4).join("\n")));
  const again = (await pool.query("SELECT count(*)::int n FROM transactions WHERE user_id=$1", [userId])).rows[0].n;
  step("re-sync is idempotent (including hash-ids)", again === rows.length, `${again} rows`);
  const chf = (await pool.query("SELECT amount::text a, iso_currency c, fx_source s, original_amount::text oa FROM transactions WHERE user_id=$1 AND plaid_transaction_id LIKE '%:chf1'", [userId])).rows[0];
  step("still pending while the rate service is down", chf.s === "pending" && chf.a === "20.00");
  fxDown = false;
  await syncItem(itemId);
  const chf2 = (await pool.query("SELECT amount::text a, iso_currency c, fx_source s, original_amount::text oa FROM transactions WHERE user_id=$1 AND plaid_transaction_id LIKE '%:chf1'", [userId])).rows[0];
  step("pending row is converted once the rate service is back", chf2.s === "ecb_historical" && chf2.a === "21.00" && chf2.c === "EUR" && chf2.oa === "20.0000", JSON.stringify(chf2));
  step("every request carried a valid RS256 JWT", authFailures === 0);

  // ---- freshness: unattended syncs carry no PSU headers, refreshes do, and bank limits are respected
  const bg = seen.filter((c) => c.path !== "details");
  step("unattended syncs send no PSU headers", bg.length > 0 && bg.every((c) => Object.keys(c.psu).length === 0));
  step("account details fetched only once (saves bank calls)", seen.filter((c) => c.path === "details").length === 1);
  const { runDueSyncs } = await import("../src/services/scheduler.js");
  await pool.query("UPDATE plaid_items SET next_background_at=NULL, rate_limited_until=NULL WHERE id=$1", [itemId]);
  const ran1 = await runDueSyncs(), calls1 = seen.length, ran2 = await runDueSyncs();
  step("scheduler syncs a due item once, then waits the interval", ran1 === 1 && ran2 === 0 && seen.length === calls1);
  const nb = (await pool.query("SELECT extract(epoch from next_background_at - now())/3600 AS h FROM plaid_items WHERE id=$1", [itemId])).rows[0].h;
  step("next unattended sync is 6 hours away", Math.abs(nb - 6) < 0.1, `${Number(nb).toFixed(2)}h`);
  const before = seen.length;
  const rf = await call("/api/refresh", { method: "POST", body: "{}", headers: { "user-agent": "E2E-Browser/1.0", "accept-language": "nl-NL" } });
  const online = seen.slice(before);
  step("refresh fetches now with PSU headers", rf.status === 200 && rf.body.results[0].result === "updated" && online.length >= 2 && online.every((c) => c.psu["psu-ip-address"] && c.psu["psu-user-agent"] === "E2E-Browser/1.0" && c.psu["psu-accept-language"] === "nl-NL"), JSON.stringify(rf.body));
  const rf2 = await call("/api/refresh", { method: "POST", body: "{}" });
  step("repeated refresh within a minute is skipped", rf2.body.results[0].result === "just_updated");
  await pool.query("UPDATE plaid_items SET last_online_at=NULL WHERE id=$1", [itemId]);
  rate429 = true;
  const rf3 = await call("/api/refresh", { method: "POST", body: "{}" });
  const lim = (await pool.query("SELECT extract(epoch from rate_limited_until - now())/3600 AS h FROM plaid_items WHERE id=$1", [itemId])).rows[0].h;
  step("429 from the bank pauses that connection for 6 hours", rf3.body.results[0].result === "rate_limited" && Math.abs(lim - 6) < 0.1, JSON.stringify(rf3.body));
  const c429 = seen.length;
  await pool.query("UPDATE plaid_items SET last_online_at=NULL, next_background_at=NULL WHERE id=$1", [itemId]);
  const rf4 = await call("/api/refresh", { method: "POST", body: "{}" });
  const ran3 = await runDueSyncs();
  step("while limited, neither refresh nor scheduler call the bank", rf4.body.results[0].result === "rate_limited" && ran3 === 0 && seen.length === c429);
  rate429 = false;
  await pool.query("UPDATE plaid_items SET rate_limited_until=NULL, status='healthy' WHERE id=$1", [itemId]);

  sessionStatus = "EXPIRED";
  await syncItem(itemId);
  const st = (await pool.query("SELECT status,last_error_code FROM plaid_items WHERE id=$1", [itemId])).rows[0];
  const al = (await call("/api/alerts")).body as { type: string }[];
  step("expired consent -> needs_reauth + alert", st.status === "needs_reauth" && st.last_error_code === "EXPIRED_SESSION" && al.some((a) => a.type === "reauth_needed"));

  sessionStatus = "AUTHORIZED";
  const state2 = await new SignJWT({ n: "bunq", c: "NL", r: itemId }).setProtectedHeader({ alg: "HS256" }).setSubject(userId).setAudience("eb-auth").setExpirationTime("15m").sign(key);
  const cb2 = await post("/api/eb/callback", { code: "again", state: state2 });
  const items = (await call("/api/items")).body as { id: string; status: string }[];
  const after = (await pool.query("SELECT count(*)::int n FROM transactions WHERE user_id=$1", [userId])).rows[0].n;
  step("re-auth swaps connection and keeps history", cb2.status === 201 && items.length === 1 && items[0]!.id === cb2.body.item_id && items[0]!.status === "healthy" && after === rows.length, `${after} rows kept`);

  if (process.env.EB_E2E_KEEP) { // demo mode: leave the API and mock running so the web app can be looked at in a browser
    console.log(`TOKEN=${jwt}`);
    await new Promise(() => {});
  }
  const del = await call(`/api/items/${cb2.body.item_id}`, { method: "DELETE" });
  step("disconnect deletes connection and data", del.status === 204 && (await pool.query("SELECT count(*)::int n FROM transactions WHERE user_id=$1", [userId])).rows[0].n === 0);
  await pool.query("DELETE FROM users WHERE id=$1", [userId]);
  await pool.query("DELETE FROM fx_rates"); // the mock's made-up rates must never linger in a real rate cache (it is only a cache; real rates are refetched)
} catch (e) { console.error(e); failed++; }
finally { api.kill(); mock.close(); await pool.end(); }
console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED");
process.exit(failed ? 1 : 0);
