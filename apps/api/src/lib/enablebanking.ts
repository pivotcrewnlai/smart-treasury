import { createPrivateKey } from "node:crypto";
import { SignJWT, importPKCS8 } from "jose";
import { config } from "../config.js";

const BASE = process.env.ENABLE_BANKING_API_URL ?? "https://api.enablebanking.com"; // override only for tests with a mock server

/** Error from the Enable Banking API; carries its error code so callers can branch (e.g. EXPIRED_SESSION). */
export class EbError extends Error {
  constructor(public status: number, public code: string | undefined, message: string) { super(message); this.name = "EbError"; }
}

function pem(): string {
  const v = config.ENABLE_BANKING_PRIVATE_KEY.trim();
  const text = v.includes("BEGIN") ? v.replace(/\\n/g, "\n") : Buffer.from(v, "base64").toString("utf8");
  createPrivateKey(text); // fail fast with a clear error if the key is malformed
  return text;
}

let keyPromise: ReturnType<typeof importPKCS8> | undefined;
async function signJwt(): Promise<string> {
  keyPromise ??= importPKCS8(pem(), "RS256");
  // Enable Banking wants a short-lived RS256 JWT: kid = application id, iss = enablebanking.com, aud = api.enablebanking.com.
  return new SignJWT({})
    .setProtectedHeader({ alg: "RS256", typ: "JWT", kid: config.ENABLE_BANKING_APP_ID })
    .setIssuer("enablebanking.com").setAudience("api.enablebanking.com")
    .setIssuedAt().setExpirationTime("10m")
    .sign(await keyPromise);
}

/** Headers describing the person using the app right now. Only ever passed for fetches that person triggered. */
export type PsuHeaders = Record<string, string>;

async function call<T>(method: string, path: string, body?: unknown, psu?: PsuHeaders): Promise<T> {
  const r = await fetch(`${BASE}${path}`, {
    method,
    headers: { Authorization: `Bearer ${await signJwt()}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}), ...(psu ?? {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  if (!r.ok) {
    const j = (await r.json().catch(() => ({}))) as { error?: string; message?: string };
    // Never include the request (headers hold the JWT) in the error.
    throw new EbError(r.status, j.error, `enable banking ${method} ${path.split("?")[0]} -> ${r.status} ${j.error ?? ""} ${j.message ?? ""}`.trim());
  }
  return r.json() as Promise<T>;
}

export type Aspsp = { name: string; country: string; logo?: string; psu_types?: string[]; maximum_consent_validity?: number };
export type Amount = { currency: string; amount: string };
export type EbAccount = {
  uid: string; identification_hash: string; name?: string; product?: string; details?: string; currency?: string;
  cash_account_type?: string; usage?: string; account_id?: { iban?: string; other?: { identification?: string } };
  credit_limit?: Amount;
};
// POST /sessions returns full AccountResource objects; GET /sessions/{id} returns account ids in `accounts` and the ids/hashes in `accounts_data`.
export type EbSession = { session_id: string; accounts: unknown[]; aspsp: { name: string; country: string }; access?: { valid_until?: string } };
export type EbSessionAccount = { uid: string; identification_hash: string };
export type EbSessionInfo = { status: string; accounts_data?: EbSessionAccount[]; aspsp?: { name: string; country: string }; access?: { valid_until?: string } };
export type EbBalance = { name: string; balance_amount: Amount; balance_type: string };
export type EbTransaction = {
  entry_reference?: string | null; transaction_id?: string | null; transaction_amount: Amount;
  credit_debit_indicator: "CRDT" | "DBIT"; status: string; booking_date?: string | null; value_date?: string | null; transaction_date?: string | null;
  creditor?: { name?: string } | null; debtor?: { name?: string } | null;
  creditor_account?: { iban?: string | null; other?: { identification?: string | null } | null } | null; debtor_account?: { iban?: string | null } | null; reference_number?: string | null; remittance_information?: string[] | null;
  bank_transaction_code?: { description?: string; code?: string; sub_code?: string } | null; merchant_category_code?: string | null; note?: string | null;
  // ISO 20022 exchange information. The API calls this `exchange_rate` (an object); its rate is a string. Rarely present.
  exchange_rate?: { unit_currency?: string | null; exchange_rate?: string | null; rate_type?: string | null; instructed_amount?: Amount | null } | null;
};

export const listAspsps = (country: string) =>
  call<{ aspsps: Aspsp[] }>("GET", `/aspsps?country=${encodeURIComponent(country)}&psu_type=personal`).then((r) => r.aspsps);

export const startAuth = (p: { name: string; country: string; state: string; validUntil: Date }) =>
  call<{ url: string; authorization_id: string }>("POST", "/auth", {
    access: { valid_until: p.validUntil.toISOString() },
    aspsp: { name: p.name, country: p.country },
    state: p.state,
    redirect_url: config.ENABLE_BANKING_REDIRECT_URL,
    psu_type: "personal",
  });

export const createSession = (code: string) => call<EbSession>("POST", "/sessions", { code });
export const deleteSession = (sessionId: string) => call<unknown>("DELETE", `/sessions/${encodeURIComponent(sessionId)}`);
export const getSession = (sessionId: string) => call<EbSessionInfo>("GET", `/sessions/${encodeURIComponent(sessionId)}`);
export const getBalances = (uid: string, psu?: PsuHeaders) => call<{ balances: EbBalance[] }>("GET", `/accounts/${uid}/balances`, undefined, psu).then((r) => r.balances);
export const getDetails = (uid: string, psu?: PsuHeaders) => call<Partial<EbAccount>>("GET", `/accounts/${uid}/details`, undefined, psu);

/** All booked transactions from dateFrom (or the longest period the bank allows), following continuation keys. */
export async function getTransactions(uid: string, dateFrom?: string, psu?: PsuHeaders): Promise<EbTransaction[]> {
  const out: EbTransaction[] = [];
  let key: string | undefined;
  do {
    const q = new URLSearchParams({ transaction_status: "BOOK" });
    if (dateFrom) q.set("date_from", dateFrom); else q.set("strategy", "longest");
    if (key) q.set("continuation_key", key);
    const r = await call<{ transactions: EbTransaction[]; continuation_key?: string | null }>("GET", `/accounts/${uid}/transactions?${q}`, undefined, psu);
    out.push(...r.transactions);
    key = r.continuation_key ?? undefined;
  } while (key && out.length < 20_000);
  return out;
}
