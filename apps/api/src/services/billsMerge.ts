/** Pure bill logic (no database): rolling dates forward and merging the user's edits over detected streams. */

import { isAutomaticKind } from "../lib/payKind.js";

export type Stream = { key: string; name: string; amount: number; frequency: string; nextDate: string | null; isSubscription: boolean; currency: string; lastAmount?: number | null;
  lastDate?: string | null; payeeIban?: string | null; payeeReference?: string | null; payKind?: string | null;
  /** Booked value in the reporting currency, when `amount` is in the bill's own currency (NOK bills). */ baseAmount?: number | null };
export type Override = { id: string; streamKey: string | null; hidden: boolean; amount: number | null; nextDate: string | null;
  name: string | null; currency: string | null; frequency: string | null; isSubscription: boolean;
  payeeIban?: string | null; payeeReference?: string | null; automatic?: boolean | null };
export type Bill = { id: string; source: "detected" | "manual"; name: string; amount: number; currency: string; frequency: string;
  /** Usual booked value in the reporting currency; null when unknown or when the amount was typed in (then today's rate is used). */
  baseAmount: number | null;
  nextDate: string; isSubscription: boolean; hidden: boolean; edited: boolean; overdue: boolean;
  /** Set when the latest payment differs from the usual amount by at least 5% and 0.50 (5% keeps exchange-rate wobble on converted bills from looking like a price change; 1% is enough for a bill compared in its own currency). */
  priceChange: { from: number; to: number } | null; yearlyCost: number;
  /** Date of the last payment seen for this bill (detected bills only). */
  lastPaid: string | null; payeeIban: string | null; payeeReference: string | null;
  /** Taken from the account without you doing anything (direct debit, card subscription, standing order). Still counts in the cash-flow forecast. */
  automatic: boolean;
  /** Why it counts as automatic: "you" (marked by hand), or how the bank paid it (card, direct_debit, standing_order, avtalegiro). Null when not automatic. */
  automaticWhy: string | null;
  /** How the payments usually go out, when the bank's data says so. */
  payKind: string | null;
  /** The last payment was seen in the last 10 days, so this bill is done for now and goes to "Paid recently". */
  paidRecently: boolean;
  /** Not marked either way, but it looks automatic: a subscription with no payee account (card payments have none). Only a hint, never applied on its own. */
  looksAutomatic: boolean };

const OVERDUE_GRACE_DAYS = 7;
export const PAID_RECENT_DAYS = 10;
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const utc = (s: string) => new Date(`${s}T00:00:00Z`);

/** Date + one period. Month steps keep the original day where possible and clamp to the month's last day (31st -> 30th/28th). */
function step(s: string, frequency: string, anchorDay: number): string {
  const d = utc(s);
  switch (frequency) {
    case "WEEKLY": d.setUTCDate(d.getUTCDate() + 7); return ymd(d);
    case "BIWEEKLY": d.setUTCDate(d.getUTCDate() + 14); return ymd(d);
    case "SEMI_MONTHLY": d.setUTCDate(d.getUTCDate() + 15); return ymd(d);
    case "ANNUALLY": case "MONTHLY": {
      const months = frequency === "ANNUALLY" ? 12 : 1;
      const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1));
      const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
      first.setUTCDate(Math.min(anchorDay, last));
      return ymd(first);
    }
    default: throw new Error(`unknown frequency ${frequency}`);
  }
}

/** First occurrence on or after `today` (returns `date` itself when it is not in the past). */
export function nextOccurrence(date: string, frequency: string, today: string): string {
  const anchor = utc(date).getUTCDate();
  let d = date;
  for (let i = 0; d < today && i < 5000; i++) d = step(d, frequency, anchor);
  return d;
}

/** Every occurrence from `from` to `to` inclusive, starting at the schedule anchored on `nextDate`. */
export function occurrences(nextDate: string, frequency: string, from: string, to: string): string[] {
  const anchor = utc(nextDate).getUTCDate();
  const out: string[] = [];
  let d = nextOccurrence(nextDate, frequency, from);
  for (let i = 0; d <= to && i < 5000; i++) { out.push(d); d = step(d, frequency, anchor); }
  return out;
}

const PER_YEAR: Record<string, number> = { WEEKLY: 52, BIWEEKLY: 26, SEMI_MONTHLY: 24, MONTHLY: 12, ANNUALLY: 1 };
export const yearlyCost = (amount: number, frequency: string) => Math.round(amount * (PER_YEAR[frequency] ?? 0) * 100) / 100;
/** Latest payment vs the usual (median) amount: a real change, not rounding noise. */
export function priceChange(usual: number, last: number | null | undefined, minShare = 0.05): { from: number; to: number } | null {
  if (last == null || usual <= 0) return null;
  const diff = Math.abs(last - usual);
  return diff >= 0.5 && diff >= usual * minShare ? { from: usual, to: last } : null;
}

const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);

/** Your own mark always wins. Without one, a bill the bank pays by itself (card, direct debit, standing order) is automatic; with no data either way, a
 *  subscription with no payee account only gets a hint. */
function autoFields(mark: boolean | null | undefined, kind: string | null | undefined, noPayeeSubscription: boolean) {
  if (mark === true) return { automatic: true, automaticWhy: "you", looksAutomatic: false };
  if (mark === false) return { automatic: false, automaticWhy: null, looksAutomatic: false };
  if (kind === "avtalegiro" || isAutomaticKind(kind)) return { automatic: true, automaticWhy: kind, looksAutomatic: false };
  return { automatic: false, automaticWhy: null, looksAutomatic: !kind && noPayeeSubscription };
}

/** Detected outflow streams with the user's edits applied, plus bills added by hand. Hidden bills are kept but flagged. */
export function mergeBills(streams: Stream[], overrides: Override[], today: string): Bill[] {
  const byKey = new Map(overrides.filter((o) => o.streamKey).map((o) => [o.streamKey!, o]));
  const out: Bill[] = [];
  const place = (raw: string, frequency: string, allowOverdue: boolean) => {
    const late = daysBetween(raw, today);
    if (allowOverdue && raw < today && late <= OVERDUE_GRACE_DAYS) return { nextDate: raw, overdue: true };
    return { nextDate: nextOccurrence(raw, frequency, today), overdue: false };
  };
  for (const s of streams) {
    const o = byKey.get(s.key);
    const raw = o?.nextDate ?? s.nextDate;
    if (!raw) continue;
    const p = place(raw, s.frequency, true);
    out.push({ id: s.key, source: "detected", name: s.name, amount: o?.amount ?? s.amount, currency: o?.amount != null && o.currency ? o.currency : s.currency,
      baseAmount: o?.amount != null ? null : s.baseAmount ?? null, frequency: s.frequency, nextDate: p.nextDate, overdue: p.overdue, isSubscription: s.isSubscription, hidden: !!o?.hidden,
      edited: !!(o && (o.amount != null || o.nextDate != null)),
      priceChange: o?.amount != null ? null : priceChange(s.amount, s.lastAmount, s.baseAmount != null ? 0.01 : 0.05), yearlyCost: yearlyCost(o?.amount ?? s.amount, s.frequency),
      lastPaid: s.lastDate ?? null, payeeIban: o?.payeeIban ?? s.payeeIban ?? null, payeeReference: o?.payeeReference ?? s.payeeReference ?? null,
      ...autoFields(o?.automatic, s.currency === "NOK" && s.payKind === "direct_debit" ? "avtalegiro" : s.payKind, s.isSubscription && !(o?.payeeIban ?? s.payeeIban)),
      payKind: s.payKind ?? null, paidRecently: !p.overdue && !!s.lastDate && daysBetween(s.lastDate, today) >= 0 && daysBetween(s.lastDate, today) <= PAID_RECENT_DAYS });
  }
  for (const o of overrides) {
    if (o.streamKey || !o.name || o.amount == null || !o.frequency || !o.nextDate) continue;
    const p = place(o.nextDate, o.frequency, false);
    out.push({ id: `manual:${o.id}`, source: "manual", name: o.name, amount: o.amount, currency: o.currency ?? "EUR", baseAmount: null, frequency: o.frequency,
      nextDate: p.nextDate, overdue: false, isSubscription: o.isSubscription, hidden: o.hidden, edited: false, priceChange: null, yearlyCost: yearlyCost(o.amount, o.frequency),
      lastPaid: null, payeeIban: o.payeeIban ?? null, payeeReference: o.payeeReference ?? null,
      automatic: o.automatic === true, automaticWhy: o.automatic === true ? "you" : null, looksAutomatic: false, payKind: null, paidRecently: false });
  }
  return out.sort((a, b) => a.nextDate.localeCompare(b.nextDate) || a.name.localeCompare(b.name));
}

/** Suggest moving money from another account that can cover the shortfall and still keep a buffer. Suggestion only, nothing is moved. */
export function suggestTopUp(short: number, target: string, balances: { name: string; base: number }[], buffer: number, cur: string): string {
  const src = balances.filter((b) => b.name !== target && b.base - short >= buffer).sort((x, y) => y.base - x.base)[0];
  return src ? ` Moving about ${Math.ceil(short)} ${cur} from ${src.name} would cover it.` : " No other account has enough spare to cover it.";
}

export type BillTotals = { total: number; skipped: number; open: number; paidAgain: number; automatic: number };
/** What leaves the account for visible bills within `days` days (weekly bills count each time). `total` is the sum of three parts that never
 *  overlap: `open` (still to pay by hand), `paidAgain` (paid recently, next payment already in this period) and `automatic`.
 *  Bills without an exchange rate are counted in `skipped` instead. */
export function billTotals(bills: (Bill & { amountBase: number | null })[], today: string, days: number): BillTotals {
  const end = ymd(new Date(utc(today).getTime() + days * 864e5));
  const sum = { open: 0, paidAgain: 0, automatic: 0 };
  let skipped = 0;
  for (const b of bills) {
    if (b.hidden) continue;
    const n = occurrences(b.overdue ? today : b.nextDate, b.frequency, today, end).length;
    if (!n) continue;
    if (b.amountBase === null) skipped++; else sum[b.automatic ? "automatic" : b.paidRecently ? "paidAgain" : "open"] += b.amountBase * n;
  }
  const r = (n: number) => Math.round(n * 100) / 100;
  return { total: r(sum.open + sum.paidAgain + sum.automatic), skipped, open: r(sum.open), paidAgain: r(sum.paidAgain), automatic: r(sum.automatic) };
}
