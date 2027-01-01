import { config } from "../config.js";
import { pool } from "../db.js";

/**
 * Currency normalization. Money is handled as scaled integers (BigInt), never floats, so amounts cannot drift.
 * Amounts are treated as 2-decimal currencies, matching the numeric(16,2) `amount` column.
 */

// ---------- exact decimal helpers ----------
const RATE_SCALE = 8;

/** "12.345" -> 1235n at scale 2. Rounds half away from zero. Throws on anything that is not a plain decimal. */
function scaled(s: string, scale: number): bigint {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(s.trim());
  if (!m) throw new Error(`not a decimal: ${s}`);
  const [, sign, int, frac = ""] = m;
  let v = BigInt(int! + frac.slice(0, scale).padEnd(scale, "0"));
  if ((frac[scale] ?? "0") >= "5") v += 1n;
  return sign ? -v : v;
}

function fmt(v: bigint, scale: number): string {
  const neg = v < 0n, a = neg ? -v : v, d = 10n ** BigInt(scale);
  return `${neg ? "-" : ""}${a / d}.${(a % d).toString().padStart(scale, "0")}`;
}

/** amount x rate, rounded half away from zero to 2 decimals (the ROUND_HALF_UP of the usual Decimal recipe). */
export function convert(amount: string, rate: string): string {
  const prod = scaled(amount, 2) * scaled(rate, RATE_SCALE);
  const neg = prod < 0n, p = neg ? -prod : prod, d = 10n ** BigInt(RATE_SCALE);
  let q = p / d;
  if (p % d >= d / 2n) q += 1n;
  return fmt(neg ? -q : q, 2);
}

export function invert(rate: string): string {
  const r = scaled(rate, RATE_SCALE);
  if (r <= 0n) throw new Error("rate must be positive");
  const n = 10n ** BigInt(RATE_SCALE * 2);
  return fmt((n + r / 2n) / r, RATE_SCALE);
}

// ---------- historical rates ----------
type Lookup = (from: string, to: string, date: string) => Promise<string>;
const memo = new Map<string, { rate: string; at: number }>(); // rates for today/future are not final: keep them only briefly

/**
 * Reference rate (`to` per 1 `from`) for a date. Weekends and bank holidays have no ECB fixing: the service answers with the
 * most recent business day's rate, which is what ledgers want. Past dates are cached in the database for good.
 */
export const ecbRate: Lookup = async (from, to, date) => {
  if (from === to) return "1.00000000";
  const today = new Date().toISOString().slice(0, 10);
  const final = date < today;
  if (final) {
    const hit = await pool.query("SELECT rate::text FROM fx_rates WHERE rate_date=$1 AND base=$2 AND target=$3", [date, from, to]);
    if (hit.rows[0]) return hit.rows[0].rate as string;
  } else {
    const m = memo.get(`${date}:${from}:${to}`);
    if (m && Date.now() - m.at < 10 * 60_000) return m.rate;
  }
  const url = `${config.FX_API_URL}/${final ? date : "latest"}?base=${encodeURIComponent(from)}&symbols=${encodeURIComponent(to)}`;
  const r = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`fx rate service answered ${r.status} for ${from}->${to} on ${date}`);
  const j = (await r.json()) as { date?: string; rates?: Record<string, number> };
  const n = j.rates?.[to];
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) throw new Error(`fx rate service has no ${from}->${to} rate for ${date}`);
  const rate = n.toFixed(RATE_SCALE);
  if (final) {
    await pool.query("INSERT INTO fx_rates(rate_date,base,target,rate,source_date) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
      [date, from, to, rate, j.date ?? date]);
  } else memo.set(`${date}:${from}:${to}`, { rate, at: Date.now() });
  return rate;
};

// ---------- normalization ----------
export type FxSource = "native" | "bank_provided" | "ecb_historical" | "pending";
export type BankRate = { unit_currency?: string | null; exchange_rate?: string | null };
export type Normalized = {
  original_amount: string; original_currency: string;
  amount: string; currency: string; fx_rate: string | null; fx_source: FxSource;
};

const TOLERANCE = 0.05; // a bank-supplied rate must agree with the ECB rate within 5%, otherwise it is probably about another currency pair

/** The bank's rate as "base per 1 original currency", or null when it cannot be read unambiguously. */
function bankImpliedRate(b: BankRate | null | undefined, from: string, to: string): string | null {
  if (!b?.exchange_rate || !/^\d+(\.\d+)?$/.test(b.exchange_rate.trim())) return null;
  try {
    if (b.unit_currency === from) return fmt(scaled(b.exchange_rate, RATE_SCALE), RATE_SCALE);
    if (b.unit_currency === to) return invert(b.exchange_rate.trim());
  } catch { /* unreadable */ }
  return null;
}

/**
 * amount: signed decimal string in `currency`. date: booking date (callers fall back to value date).
 * 1) already in the reporting currency -> as is; 2) the bank's own rate, if it is plausible; 3) the ECB rate of that day.
 * If no rate can be had the result is 'pending': the original figures are kept and a later sync retries.
 */
export async function normalize(
  amount: string, currency: string, date: string, bank?: BankRate | null,
  target: string = config.BASE_CURRENCY, lookup: Lookup = ecbRate,
): Promise<Normalized> {
  const base = { original_amount: amount, original_currency: currency };
  if (currency === target) return { ...base, amount: fmt(scaled(amount, 2), 2), currency: target, fx_rate: "1.00000000", fx_source: "native" };

  const claimed = bankImpliedRate(bank, currency, target);
  let ref: string | null = null;
  try { ref = await lookup(currency, target, date); } catch { /* handled below */ }

  if (claimed && (!ref || Math.abs(Number(claimed) / Number(ref) - 1) <= TOLERANCE)) {
    return { ...base, amount: convert(amount, claimed), currency: target, fx_rate: claimed, fx_source: "bank_provided" };
  }
  if (ref) return { ...base, amount: convert(amount, ref), currency: target, fx_rate: ref, fx_source: "ecb_historical" };
  return { ...base, amount: fmt(scaled(amount, 2), 2), currency, fx_rate: null, fx_source: "pending" };
}

/**
 * Converts rows that are not yet in the reporting currency: rows stored before this feature, rows whose rate was unavailable
 * ('pending'), and rows from providers that do not normalize themselves. Idempotent; never throws.
 */
export async function normalizeBacklog(userId?: string): Promise<number> {
  let done = 0;
  try {
    const rows = await pool.query(
      `SELECT id, COALESCE(original_amount, amount)::text AS amt, COALESCE(original_currency, iso_currency, $1) AS cur, posted_date::text AS d
         FROM transactions
        WHERE removed_at IS NULL AND ($2::uuid IS NULL OR user_id=$2)
          AND (fx_source IS NULL OR fx_source='pending' OR iso_currency IS DISTINCT FROM $1)
        ORDER BY posted_date DESC LIMIT 2000`, [config.BASE_CURRENCY, userId ?? null]);
    for (const t of rows.rows as { id: string; amt: string; cur: string; d: string }[]) {
      const n = await normalize(t.amt, t.cur, t.d);
      if (n.fx_source === "pending") continue; // still no rate: leave as is, try again next time
      await pool.query(
        "UPDATE transactions SET amount=$2, iso_currency=$3, original_amount=$4, original_currency=$5, fx_rate=$6, fx_source=$7 WHERE id=$1",
        [t.id, n.amount, n.currency, n.original_amount, n.original_currency, n.fx_rate, n.fx_source]);
      done++;
    }
  } catch (e) {
    console.error(JSON.stringify({ level: "error", msg: "fx backlog failed", err: String((e as Error).message).slice(0, 200) }));
  }
  return done;
}

/** Convert a balance to the reporting currency at today's ECB rate. Returns null if no rate can be had (callers then skip, never guess). */
export async function toBase(amount: number | string | null, currency: string | null, lookup: Lookup = ecbRate): Promise<string | null> {
  if (amount === null || amount === undefined) return null;
  const from = (currency ?? config.BASE_CURRENCY).toUpperCase();
  const amt = Number(amount).toFixed(2);
  if (from === config.BASE_CURRENCY) return amt;
  try { return convert(amt, await lookup(from, config.BASE_CURRENCY, new Date().toISOString().slice(0, 10))); } catch { return null; }
}
