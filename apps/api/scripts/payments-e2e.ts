// Runs the real API against local Postgres and checks the payment gates end to end. No bank, no network.
// Needs: migrated DB + DATABASE_URL, TOKEN_ENC_KEYS, JWT_SECRET. Run: npm -w apps/api run e2e:pay
import { spawn } from "node:child_process";
import { SignJWT } from "jose";
import { pool } from "../src/db.js";
import { config } from "../src/config.js";

const PORT = Number(process.env.PAY_E2E_PORT ?? 8921);
const env = { ...process.env, PORT: String(PORT), PAYMENTS_ENABLED: "true", ENABLE_SCHEDULER: "false" };
const api = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], { env, stdio: ["ignore", "ignore", "inherit"] });
let failed = 0;
const step = (n: string, ok: boolean, d = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${ok ? "" : "  " + d}`); if (!ok) failed++; };
try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://127.0.0.1:${PORT}/healthz`)).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 250)); }
  const u = await pool.query("INSERT INTO users(email) VALUES ($1) RETURNING id", [`pay+${Date.now()}@example.com`]);
  const userId = u.rows[0].id as string;
  const jwt = await new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setSubject(userId).setExpirationTime("1h").sign(new TextEncoder().encode(config.JWT_SECRET));
  const call = async (path: string, init: { method?: string; body?: object } = {}) => {
    const r = await fetch(`http://127.0.0.1:${PORT}/api${path}`, { method: init.method ?? "GET", headers: { authorization: `Bearer ${jwt}`, ...(init.body ? { "content-type": "application/json" } : {}) }, body: init.body ? JSON.stringify(init.body) : undefined });
    return { status: r.status, body: (r.status === 204 ? null : await r.json().catch(() => null)) as any };
  };
  const IBAN = "NL91 ABNA 0417 1643 00";
  const s0 = await call("/pay/settings");
  step("payments are off by default", s0.body.enabled === false && s0.body.providerConnected === false);
  const badI = await call("/pay/payees", { method: "POST", body: { name: "Landlord", iban: "NL91ABNA0417164301" } });
  step("IBAN with a typo is rejected", badI.status === 400);
  const pa = await call("/pay/payees", { method: "POST", body: { name: "Landlord", iban: IBAN } });
  step("payee saved with a cooling-off period", pa.status === 201 && pa.body.coolingOffHours === 24);
  step("same IBAN cannot be saved twice", (await call("/pay/payees", { method: "POST", body: { name: "Again", iban: IBAN } })).status === 409);
  const payeeId = pa.body.id as string;
  const try1 = await call("/pay/drafts", { method: "POST", body: { payeeId, amount: 50 } });
  step("a draft is refused while payments are off", try1.status === 422 && /switched off/.test(try1.body.error), JSON.stringify(try1.body));
  step("limits above the hard ceiling are refused", (await call("/pay/settings", { method: "PATCH", body: { maxPerPayment: 5000 } })).status === 400);
  step("payments can be switched on with limits", (await call("/pay/settings", { method: "PATCH", body: { enabled: true, maxPerPayment: 100, maxPerDay: 150 } })).status === 200);
  const try2 = await call("/pay/drafts", { method: "POST", body: { payeeId, amount: 50 } });
  step("a brand-new payee is still blocked (cooling-off)", try2.status === 422 && /cooling-off/.test(try2.body.error), JSON.stringify(try2.body));
  await pool.query("UPDATE payees SET usable_after=now()-interval '1 minute' WHERE id=$1", [payeeId]); // pretend 24h passed
  step("unknown payee id is refused", (await call("/pay/drafts", { method: "POST", body: { payeeId: "11111111-1111-1111-1111-111111111111", amount: 5 } })).status === 422);
  step("over the per-payment limit is refused", (await call("/pay/drafts", { method: "POST", body: { payeeId, amount: 101 } })).status === 422);
  const d1 = await call("/pay/drafts", { method: "POST", body: { payeeId, amount: 90, reference: "Rent" } });
  step("a valid draft is prepared", d1.status === 201 && !!d1.body.id, JSON.stringify(d1.body));
  const over = await call("/pay/drafts", { method: "POST", body: { payeeId, amount: 90 } });
  step("daily limit counts prepared drafts too", over.status === 422 && /daily limit/.test(over.body.error), JSON.stringify(over.body));
  step("confirm with a wrong amount is refused", (await call(`/pay/drafts/${d1.body.id}/confirm`, { method: "POST", body: { amount: 91, ibanLast4: "4300" } })).status === 422);
  step("confirm with a wrong IBAN ending is refused", (await call(`/pay/drafts/${d1.body.id}/confirm`, { method: "POST", body: { amount: 90, ibanLast4: "9999" } })).status === 422);
  const c = await call(`/pay/drafts/${d1.body.id}/confirm`, { method: "POST", body: { amount: 90, ibanLast4: "4300" } });
  step("a confirmed draft sends nothing while no provider is connected", c.status === 202 && c.body.status === "failed" && /nothing was sent/.test(c.body.error), JSON.stringify(c.body));
  step("a finished draft cannot be confirmed again", (await call(`/pay/drafts/${d1.body.id}/confirm`, { method: "POST", body: { amount: 90, ibanLast4: "4300" } })).status === 409);
  const d2 = await call("/pay/drafts", { method: "POST", body: { payeeId, amount: 10 } });
  const cc = d2.status === 201 ? await call(`/pay/drafts/${d2.body.id}/cancel`, { method: "POST" }) : null;
  step("a prepared draft can be cancelled", d2.status === 201 && cc?.status === 200, JSON.stringify([d2.body, cc?.body]));
  await pool.query("UPDATE payment_drafts SET expires_at=now()-interval '1 minute' WHERE id=$1", [d1.body.id]);
  const d3 = await call("/pay/drafts", { method: "POST", body: { payeeId, amount: 10 } });
  await pool.query("UPDATE payment_drafts SET expires_at=now()-interval '1 minute' WHERE id=$1", [d3.body.id]);
  step("an expired draft cannot be confirmed", (await call(`/pay/drafts/${d3.body.id}/confirm`, { method: "POST", body: { amount: 10, ibanLast4: "4300" } })).status === 409);
  const log = await call("/pay/drafts");
  step("every attempt is in the log, IBAN shown only as its last 4", log.body.length === 3 && log.body.every((x: any) => x.iban_last4 === "4300" && !("iban" in x)), JSON.stringify(log.body).slice(0, 200));
  const dp = await call(`/pay/payees/${payeeId}`, { method: "DELETE" });
  step("a payee with history cannot be deleted", dp.status === 409, JSON.stringify(dp));
  // Two requests at once must not both fit under the daily limit (150): 80 + 80.
  const race = await Promise.all([1, 2].map(() => call("/pay/drafts", { method: "POST", body: { payeeId, amount: 80 } })));
  const wins = race.filter((r) => r.status === 201);
  step("two simultaneous drafts cannot both pass the daily limit", wins.length === 1 && race.filter((r) => r.status === 422).length === 1, JSON.stringify(race.map((r) => r.status)));
  await pool.query("UPDATE payees SET usable_after=now()+interval '1 hour' WHERE id=$1", [payeeId]);
  const late = await call(`/pay/drafts/${wins[0]!.body.id}/confirm`, { method: "POST", body: { amount: 80, ibanLast4: "4300" } });
  step("rules are checked again at confirm (payee back in cooling-off)", late.status === 422 && /cooling-off/.test(late.body.error), JSON.stringify(late.body));
  await pool.query("UPDATE payment_drafts SET expires_at=now()-interval '1 minute' WHERE id=$1", [wins[0]!.body.id]);
  const log2 = await call("/pay/drafts");
  step("an expired draft shows as expired in the log without being touched", log2.body.find((x: any) => x.id === wins[0]!.body.id)?.status === "expired");
  await pool.query("DELETE FROM users WHERE id=$1", [userId]);
} finally { api.kill(); await pool.end(); }
console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED");
process.exit(failed ? 1 : 0);
