import { createHash } from "node:crypto";
import { bookingKind, pickPayeeBooking } from "./payHelpers.js";
import { priceCheck } from "./billsMerge.js";
import { pool } from "../db.js";
import { config } from "../config.js";
import { streamKind } from "../lib/payKind.js";

const FREQ: [string, number, number][] = [["WEEKLY", 6, 8], ["BIWEEKLY", 13, 16], ["MONTHLY", 26, 35], ["ANNUALLY", 350, 380]];
const median = (a: number[]): number => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] ?? 0; };
const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);

/**
 * Open banking has no recurring-transaction endpoint, so detect streams from history:
 * same counterparty, at least 3 bookings, steady interval (weekly/biweekly/monthly/annual) and similar amounts.
 */
export async function detectRecurring(userId: string) {
  const { rows } = await pool.query(
    `SELECT t.account_id, COALESCE(t.merchant_name,t.name) AS label, t.amount::float AS amount, to_char(t.posted_date,'YYYY-MM-DD') AS d, t.payee_iban, t.payee_reference, t.pay_kind, t.bank_code,
            a.iso_currency AS acct_currency, t.original_amount::float AS oa, t.original_currency AS oc
     FROM transactions t JOIN accounts a ON a.id=t.account_id
     WHERE t.user_id=$1 AND a.plaid_account_id LIKE 'eb:%' AND t.removed_at IS NULL AND NOT t.is_transfer AND t.posted_date >= current_date-400
     ORDER BY t.posted_date`, [userId]);
  const groups = new Map<string, typeof rows>();
  const activeIds: string[] = [];
  for (const r of rows) {
    const norm = String(r.label).toLowerCase().replace(/[0-9]+/g, "").replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);
    if (!norm) continue;
    const k = `${r.account_id}|${r.amount > 0 ? "out" : "in"}|${norm}`;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(r);
  }
  const today = new Date().toISOString().slice(0, 10);
  for (const [key, g] of groups) {
    if (g.length < 3) continue;
    const gaps = g.slice(1).map((r, i) => days(g[i].d, r.d));
    const gap = median(gaps);
    const freq = FREQ.find(([, lo, hi]) => gap >= lo && gap <= hi);
    if (!freq) continue;
    if (gaps.filter((x) => x >= freq[1] - 4 && x <= freq[2] + 4).length < gaps.length * 0.7) continue; // irregular
    const amts = g.map((r) => Math.abs(r.amount));
    const mid = median(amts);
    if (amts.filter((a) => Math.abs(a - mid) <= mid * 0.25).length < amts.length * 0.7) continue; // wildly varying amounts (e.g. groceries)
    const last = g[g.length - 1];
    const next = new Date(Date.parse(last.d) + gap * 864e5).toISOString().slice(0, 10);
    const outflow = last.amount > 0;
    const withIban = pickPayeeBooking(g, mid); // latest booking of the usual amount that carries the payee account (not e.g. a 0.01 iDEAL check)
    const payeeIban: string | null = outflow ? (withIban?.payee_iban ?? null) : null;
    const payeeRef: string | null = outflow ? (withIban?.payee_reference ?? last.payee_reference ?? null) : null;
    // A bill on a NOK account also keeps its amounts in NOK: that is what has to be paid, and it does not move with the exchange rate.
    const acct: string | null = last.acct_currency;
    const native = outflow && acct === "NOK" && g.every((r) => r.oc === acct && r.oa !== null) ? { currency: acct, mid: median(g.map((r) => Math.abs(r.oa))), last: Math.abs(last.oa) } : null;
    // Price rises are judged in the currency the bank booked when that is the same throughout, so an exchange-rate move is not a price rise.
    const recent = g.slice(-4), oc: string | null = recent.every((r) => r.oc && r.oc === last.oc && r.oa !== null) ? last.oc : null;
    const price = outflow ? priceCheck(g.map((r) => ({ date: r.d, amount: Math.abs(oc && r.oc === oc && r.oa !== null ? r.oa : r.amount) }))) : null;
    // How it is paid: what the bank said per booking, else the booking text (older rows). Incoming streams have no kind.
    const payKind = outflow ? streamKind(g.map((r) => bookingKind(r, acct)), acct) : null;
    const streamId = `eb:${createHash("sha256").update(key).digest("hex").slice(0, 24)}`;
    await pool.query(
      `INSERT INTO recurring_streams(user_id,account_id,plaid_stream_id,kind,description,merchant_name,frequency,
         average_amount,last_amount,last_date,predicted_next_date,is_active,is_subscription,payee_iban,payee_reference,pay_kind,native_currency,native_amount,native_last_amount,price_prior,price_latest,price_currency,price_since,updated_at)
       VALUES ($1,$2,$3,$4,$5,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,now())
       ON CONFLICT (plaid_stream_id) DO UPDATE SET frequency=EXCLUDED.frequency, average_amount=EXCLUDED.average_amount,
         last_amount=EXCLUDED.last_amount, last_date=EXCLUDED.last_date, predicted_next_date=EXCLUDED.predicted_next_date,
         is_active=EXCLUDED.is_active,
         payee_iban=EXCLUDED.payee_iban, payee_reference=EXCLUDED.payee_reference, pay_kind=EXCLUDED.pay_kind,
         native_currency=EXCLUDED.native_currency, native_amount=EXCLUDED.native_amount, native_last_amount=EXCLUDED.native_last_amount,
         price_prior=EXCLUDED.price_prior, price_latest=EXCLUDED.price_latest, price_currency=EXCLUDED.price_currency, price_since=EXCLUDED.price_since, updated_at=now()`, // recomputed from history each run, so a wrongly picked IBAN from an older version is cleared
      [userId, last.account_id, streamId, outflow ? "outflow" : "inflow", last.label, freq[0], mid, Math.abs(last.amount), last.d, next,
       Date.parse(today) - Date.parse(next) < 2 * gap * 864e5, // active unless more than two periods overdue
       outflow && /netflix|spotify|disney|videoland|youtube|apple|amazon prime|hbo|basic-?fit|abonnement/i.test(last.label), payeeIban, payeeRef, payKind, native?.currency ?? null, native?.mid ?? null, native?.last ?? null,
       price?.prior ?? null, price?.latest ?? null, price ? oc ?? config.BASE_CURRENCY : null, price?.risenSince ?? null]);
    activeIds.push(streamId);
  }
  await pool.query(
    `UPDATE recurring_streams SET is_active=false, updated_at=now()
     WHERE user_id=$1 AND plaid_stream_id LIKE 'eb:%' AND is_active AND NOT (plaid_stream_id = ANY($2::text[]))`, [userId, activeIds]);
}
