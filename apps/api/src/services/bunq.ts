import { generateKeyPairSync, createSign, createHash } from "node:crypto";
import { config } from "../config.js";
import { pool } from "../db.js";
import { encrypt, decrypt } from "../lib/crypto.js";

/**
 * bunq draft payments. The ONLY payment call in this file is POST .../draft-payment: bunq holds the draft until you accept it in the
 * bunq app, so the app itself can never move money. There is deliberately no call to the direct /payment endpoint.
 * Not yet checked against the real bunq service (its test system was refusing new test users): the first run is on a sandbox key.
 */
const SANDBOX = "https://public-api.sandbox.bunq.com/v1";
const PRODUCTION = "https://api.bunq.com/v1";

/** Why the configured key/environment combination is refused, or null if it is fine to use. Pure, so it is unit-tested. */
export function bunqProblem(c: { key: string; env: string; allowProduction: string }): string | null {
  if (!c.key) return "no bunq key is set";
  const sandboxKey = c.key.startsWith("sandbox_");
  if (c.env === "production") {
    if (c.allowProduction !== "true") return "a real-account bunq setup needs BUNQ_ALLOW_PRODUCTION=true, which is off";
    if (sandboxKey) return "BUNQ_ENV is production but the key is a sandbox key";
    return null;
  }
  if (!sandboxKey) return "the key does not start with sandbox_, so it looks like a real-account key; it is refused while BUNQ_ENV=sandbox and is never sent anywhere";
  return null;
}
export const bunqStatus = () => {
  const problem = bunqProblem({ key: config.BUNQ_API_KEY, env: config.BUNQ_ENV, allowProduction: config.BUNQ_ALLOW_PRODUCTION });
  return { configured: !!config.BUNQ_API_KEY, usable: !problem, problem, env: config.BUNQ_ENV };
};

function baseUrl(): string {
  if (config.BUNQ_API_BASE) {
    const u = new URL(config.BUNQ_API_BASE);
    if (!["127.0.0.1", "localhost"].includes(u.hostname)) throw new Error("BUNQ_API_BASE must be a loopback address");
    return config.BUNQ_API_BASE.replace(/\/$/, "");
  }
  return config.BUNQ_ENV === "production" ? PRODUCTION : SANDBOX;
}

/** Body of a draft payment. One entry, one required accept: you. */
export function draftBody(p: { iban: string; name: string; amount: number; currency: string; description: string }) {
  return {
    number_of_required_accepts: 1,
    entries: [{
      amount: { value: p.amount.toFixed(2), currency: p.currency },
      counterparty_alias: { type: "IBAN", value: p.iban, name: p.name },
      description: p.description.slice(0, 140),
    }],
  };
}

type Session = { token: string; userId: string; accountId: string };
let keys: { publicPem: string; privatePem: string } | null = null;
let session: Session | null = null;
let installToken = "";

const headers = (token?: string, sig?: string) => ({
  "Content-Type": "application/json", "Cache-Control": "no-cache", "User-Agent": "smart-treasury", "X-Bunq-Language": "en_US", "X-Bunq-Region": "nl_NL", "X-Bunq-Geolocation": "0 0 0 0 000",
  ...(token ? { "X-Bunq-Client-Authentication": token } : {}), ...(sig ? { "X-Bunq-Client-Signature": sig } : {}),
});
const sign = (body: string) => createSign("RSA-SHA256").update(body, "utf8").sign(keys!.privatePem, "base64");

async function call(method: "GET" | "POST", path: string, opts: { token?: string; body?: object } = {}): Promise<any[]> {
  const raw = opts.body ? JSON.stringify(opts.body) : "";
  const r = await fetch(baseUrl() + path, { method, headers: headers(opts.token, method === "POST" ? sign(raw) : undefined), body: raw || undefined, signal: AbortSignal.timeout(20000) });
  const j = (await r.json().catch(() => null)) as { Response?: any[]; Error?: { error_description?: string }[] } | null;
  if (!r.ok || !j?.Response) throw new Error(`bunq said no (${r.status}): ${j?.Error?.[0]?.error_description ?? "no details"}`);
  return j.Response;
}
const pick = (resp: any[], key: string) => resp.map((x) => x[key]).find(Boolean);

const fingerprint = () => createHash("sha256").update(config.BUNQ_API_KEY).digest("hex").slice(0, 16);
const aad = () => `bunq:${config.BUNQ_ENV}`;
/** Reuse the stored installation (encrypted) when it belongs to the same API key; otherwise register afresh and store it. */
async function ensureInstallation() {
  if (!keys) {
    const row = (await pool.query("SELECT enc_blob FROM bunq_link WHERE env=$1", [config.BUNQ_ENV])).rows[0];
    if (row) {
      try {
        const b = JSON.parse(decrypt(row.enc_blob, aad()));
        if (b.keyFp === fingerprint() && b.privatePem && b.publicPem && b.installToken) { keys = { publicPem: b.publicPem, privatePem: b.privatePem }; installToken = b.installToken; return; }
      } catch { /* unreadable or old: register again */ }
    }
  }
  const k = generateKeyPairSync("rsa", { modulusLength: 2048 });
  keys = { publicPem: k.publicKey.export({ type: "spki", format: "pem" }) as string, privatePem: k.privateKey.export({ type: "pkcs8", format: "pem" }) as string };
  const inst = await call("POST", "/installation", { body: { client_public_key: keys.publicPem } });
  installToken = pick(inst, "Token")?.token;
  if (!installToken) throw new Error("bunq installation gave no token");
  await call("POST", "/device-server", { token: installToken, body: { description: "smart-treasury", secret: config.BUNQ_API_KEY } }); // no permitted_ips: bunq then pins the key to the address it is registered from, not any address
  const blob = encrypt(JSON.stringify({ ...keys, installToken, keyFp: fingerprint() }), aad());
  await pool.query("INSERT INTO bunq_link(env, enc_blob) VALUES ($1,$2) ON CONFLICT (env) DO UPDATE SET enc_blob=$2, updated_at=now()", [config.BUNQ_ENV, blob]);
}

/** Installation (stored) -> session. Redone when the process restarts or bunq says the session is gone. */
async function ensureSession(): Promise<Session> {
  if (session) return session;
  await ensureInstallation();
  const ses = await call("POST", "/session-server", { token: installToken, body: { secret: config.BUNQ_API_KEY } });
  const token = pick(ses, "Token")?.token;
  const user = pick(ses, "UserPerson") ?? pick(ses, "UserCompany") ?? pick(ses, "UserApiKey")?.requested_by_user?.UserPerson;
  if (!token || !user?.id) throw new Error("bunq session gave no token or user");
  let accountId = config.BUNQ_MONETARY_ACCOUNT_ID;
  if (!accountId) {
    const accs = await call("GET", `/user/${user.id}/monetary-account-bank`, { token });
    const a = accs.map((x) => x.MonetaryAccountBank).find((x) => x?.status === "ACTIVE") ?? accs.map((x) => x.MonetaryAccountBank).find(Boolean);
    if (!a?.id) throw new Error("no bunq account found");
    accountId = String(a.id);
  }
  return (session = { token, userId: String(user.id), accountId });
}

/** Creates a draft payment in bunq. Returns its id. The payment only happens if you accept it in the bunq app. */
export async function createBunqDraft(p: { iban: string; name: string; amount: number; currency: string; description: string }): Promise<string> {
  const problem = bunqStatus().problem;
  if (problem) throw new Error(`bunq is not usable: ${problem}`);
  const s = await ensureSession().catch(async (e) => {
    session = null;
    // Forget the stored installation only when bunq refuses it (401/403), not on a network hiccup, then register afresh once.
    if (!/\(40[13]\)/.test(String(e))) throw e;
    keys = null;
    await pool.query("DELETE FROM bunq_link WHERE env=$1", [config.BUNQ_ENV]);
    try { return await ensureSession(); } catch (e2) { session = null; throw e2; }
  });
  const resp = await call("POST", `/user/${s.userId}/monetary-account/${s.accountId}/draft-payment`, { token: s.token, body: draftBody(p) }).catch((e) => { if (/\(40[13]\)/.test(String(e))) session = null; throw e; });
  const id = pick(resp, "Id")?.id;
  if (!id) throw new Error("bunq accepted the draft but returned no id");
  return String(id);
}
/** Tests only. */
export const _resetBunqSession = () => { session = null; installToken = ""; };
