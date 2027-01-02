import { pool } from "../db.js";
import { config } from "../config.js";
import { toBase } from "../lib/fx.js";
import { mergeBills, occurrences, type Bill, type Override, type Stream } from "./billsMerge.js";

export const today = () => new Date().toISOString().slice(0, 10);
const addDays = (s: string, n: number) => new Date(Date.parse(`${s}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

export type BillOut = Bill & { amountBase: number | null; occurrences30: number };

export async function loadOverrides(userId: string): Promise<Override[]> {
  const { rows } = await pool.query(
    `SELECT id, stream_key, hidden, amount::float AS amount, to_char(next_date,'YYYY-MM-DD') AS next_date, name, currency, frequency, is_subscription, payee_iban, payee_reference, automatic
     FROM bill_overrides WHERE user_id=$1`, [userId]);
  return rows.map((r) => ({ id: r.id, streamKey: r.stream_key, hidden: r.hidden, amount: r.amount, nextDate: r.next_date, name: r.name,
    currency: r.currency, frequency: r.frequency, isSubscription: r.is_subscription, payeeIban: r.payee_iban, payeeReference: r.payee_reference, automatic: r.automatic }));
}

/** Detected outflow streams are already in the reporting currency (transactions are normalized at sync). */
async function loadStreams(userId: string): Promise<Stream[]> {
  const { rows } = await pool.query(
    `SELECT plaid_stream_id AS key, description, average_amount::float AS amount, last_amount::float AS last_amount, frequency,
            to_char(predicted_next_date,'YYYY-MM-DD') AS next_date, to_char(last_date,'YYYY-MM-DD') AS last_date, is_subscription, payee_iban, payee_reference, pay_kind
     FROM recurring_streams WHERE user_id=$1 AND kind='outflow' AND is_active`, [userId]);
  return rows.map((r) => ({ key: r.key, name: r.description, amount: r.amount, lastAmount: r.last_amount, frequency: r.frequency, nextDate: r.next_date,
    isSubscription: r.is_subscription, currency: config.BASE_CURRENCY, lastDate: r.last_date, payeeIban: r.payee_iban, payeeReference: r.payee_reference, payKind: r.pay_kind }));
}

/** Merged bills with EUR amounts. `amountBase` is null when no exchange rate is available; such bills stay out of EUR totals. */
export async function loadBills(userId: string): Promise<BillOut[]> {
  const t = today();
  const merged = mergeBills(await loadStreams(userId), await loadOverrides(userId), t);
  return Promise.all(merged.map(async (b) => {
    const base = await toBase(b.amount, b.currency);
    return { ...b, amountBase: base === null ? null : Number(base),
      occurrences30: occurrences(b.overdue ? t : b.nextDate, b.frequency, t, addDays(t, 30)).length };
  }));
}

/** Sum of EUR amounts of every occurrence of visible bills within the next `days` days (weekly bills count each time). Automatic payments are left out
 *  (nothing to do for them) unless `automatic` is true, which totals only those. */
export function totalDue(bills: BillOut[], days: number, automatic = false): { total: number; skipped: number } {
  const t = today(), end = addDays(t, days);
  let total = 0, skipped = 0;
  for (const b of bills) {
    if (b.hidden || b.automatic !== automatic) continue;
    const n = occurrences(b.overdue ? t : b.nextDate, b.frequency, t, end).length;
    if (!n) continue;
    if (b.amountBase === null) skipped++; else total += b.amountBase * n;
  }
  return { total: Math.round(total * 100) / 100, skipped };
}
