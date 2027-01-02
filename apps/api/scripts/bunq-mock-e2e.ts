// Runs the real client against a local fake bunq: checks the call order, signing headers, that only /draft-payment is used, and the confirm flow.
// Run: npm -w apps/api run e2e:bunq  (needs migrated DB, TOKEN_ENC_KEYS, JWT_SECRET)
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { SignJWT } from "jose";
import { pool } from "../src/db.js";
import { config } from "../src/config.js";

const calls: { m: string; url: string; auth?: string; sig?: string; body: string }[] = [];
let failDraft = false;
const mock = createServer((req, res) => {
  let body = ""; req.on("data", (c) => (body += c));
  req.on("end", () => {
    calls.push({ m: req.method!, url: req.url!, auth: req.headers["x-bunq-client-authentication"] as string, sig: req.headers["x-bunq-client-signature"] as string, body });
    const ok = (r: unknown) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ Response: r })); };
    if (req.url === "/v1/installation") return ok([{ Id: { id: 1 } }, { Token: { token: "inst-token" } }, { ServerPublicKey: { server_public_key: "x" } }]);
    if (req.url === "/v1/device-server") return ok([{ Id: { id: 2 } }]);
    if (req.url === "/v1/session-server") return ok([{ Id: { id: 3 } }, { Token: { token: "sess-token" } }, { UserPerson: { id: 42 } }]);
    if (req.url === "/v1/user/42/monetary-account-bank") return ok([{ MonetaryAccountBank: { id: 7, status: "ACTIVE" } }]);
    if (req.url === "/v1/user/42/monetary-account/7/draft-payment") {
      if (failDraft) { res.statusCode = 400; res.setHeader("content-type", "application/json"); return res.end(JSON.stringify({ Error: [{ error_description: "nope" }] })); }
      return ok([{ Id: { id: 555 } }]);
    }
    res.statusCode = 404; res.end("{}");
  });
});
await new Promise<void>((r) => mock.listen(0, "127.0.0.1", r));
const mport = (mock.address() as { port: number }).port;
const PORT = Number(process.env.BUNQ_E2E_PORT ?? 8922);
const api = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], { env: { ...process.env, PORT: String(PORT), PAYMENTS_ENABLED: "true", ENABLE_SCHEDULER: "false", BUNQ_API_KEY: "sandbox_testkey", BUNQ_ENV: "sandbox", BUNQ_API_BASE: `http://127.0.0.1:${mport}/v1` }, stdio: ["ignore", "ignore", "inherit"] });
let failed = 0;
const step = (n: string, ok: boolean, d = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${ok ? "" : "  " + d}`); if (!ok) failed++; };
try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://127.0.0.1:${PORT}/healthz`)).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 250)); }
  const userId = (await pool.query("INSERT INTO users(email) VALUES ($1) RETURNING id", [`bunq+${Date.now()}@example.com`])).rows[0].id as string;
  const jwt = await new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setSubject(userId).setExpirationTime("1h").sign(new TextEncoder().encode(config.JWT_SECRET));
  const call = async (path: string, init: { method?: string; body?: object } = {}) => {
    const r = await fetch(`http://127.0.0.1:${PORT}/api${path}`, { method: init.method ?? "GET", headers: { authorization: `Bearer ${jwt}`, ...(init.body ? { "content-type": "application/json" } : {}) }, body: init.body ? JSON.stringify(init.body) : undefined });
    return { status: r.status, body: (await r.json().catch(() => null)) as any };
  };
  step("settings show bunq as the provider", (await call("/pay/settings")).body.provider === "bunq");
  await call("/pay/settings", { method: "PATCH", body: { enabled: true, maxPerPayment: 200, maxPerDay: 300 } });
  const payeeId = (await call("/pay/payees", { method: "POST", body: { name: "Landlord", iban: "NL91 ABNA 0417 1643 00" } })).body.id as string;
  await pool.query("UPDATE payees SET usable_after=now()-interval '1 minute' WHERE id=$1", [payeeId]);
  const d1 = await call("/pay/drafts", { method: "POST", body: { payeeId, amount: 90, reference: "Rent" } });
  const c1 = await call(`/pay/drafts/${d1.body.id}/confirm`, { method: "POST", body: { amount: 90, ibanLast4: "4300" } });
  step("confirm creates a bunq draft and logs it as sent", c1.status === 202 && c1.body.status === "sent", JSON.stringify(c1.body));
  const row = (await pool.query("SELECT status, provider, provider_ref FROM payment_drafts WHERE id=$1", [d1.body.id])).rows[0];
  step("log row has provider and bunq draft id", row.status === "sent" && row.provider === "bunq" && row.provider_ref === "555", JSON.stringify(row));
  const seq = calls.map((c) => c.url);
  step("calls go installation, device, session, accounts, draft-payment in order", seq.join(",") === "/v1/installation,/v1/device-server,/v1/session-server,/v1/user/42/monetary-account-bank,/v1/user/42/monetary-account/7/draft-payment", seq.join(","));
  step("no call ever goes to the direct payment endpoint", !calls.some((c) => /\/payment($|\?|\/)/.test(c.url) && !/draft/.test(c.url)));
  const dr = calls.find((c) => c.url.endsWith("/draft-payment"))!;
  const b = JSON.parse(dr.body);
  step("draft is signed, authenticated and carries the right entry", !!dr.sig && dr.auth === "sess-token" && b.entries[0]!.amount.value === "90.00" && b.entries[0]!.counterparty_alias.value === "NL91ABNA0417164300" && b.number_of_required_accepts === 1, dr.body);
  step("device registration carries the key only in the body", calls[1]!.body.includes("sandbox_testkey") && !calls.some((c) => c.url.includes("sandbox_testkey")));
  const lk = (await pool.query("SELECT enc_blob FROM bunq_link WHERE env='sandbox'")).rows[0];
  step("installation is stored encrypted, without the API key or a readable private key", !!lk && lk.enc_blob.startsWith("v1.") && !lk.enc_blob.includes("PRIVATE") && !lk.enc_blob.includes("sandbox_testkey"));
  failDraft = true;
  const d2 = await call("/pay/drafts", { method: "POST", body: { payeeId, amount: 20 } });
  const c2 = await call(`/pay/drafts/${d2.body.id}/confirm`, { method: "POST", body: { amount: 20, ibanLast4: "4300" } });
  step("a bunq refusal is logged as failed with the reason", c2.body.status === "failed" && /nope/.test(c2.body.error), JSON.stringify(c2.body));
} finally { api.kill(); mock.close(); await pool.end(); }
console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exit(failed ? 1 : 0);
