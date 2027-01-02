// Finds moves between the user's own accounts by pairing an outgoing and an incoming booking.
// Pure: no database. Amounts are in the reporting currency (positive = money out), so a NOK -> EUR move is compared after conversion.
export interface PairTxn { id: string; accountId: string; amount: number; date: string; currency: string | null; originalAmount: number | null; originalCurrency: string | null }

const DAY = 86400000;
const days = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / DAY;
const cents = (n: number) => Math.round(Math.abs(n) * 100);

/** Same cents in the same currency on both sides is a certain match; across currencies allow the rate wobble (3% or 0.50). */
function amountGap(out: PairTxn, inn: PairTxn): number | null {
  const oc = out.originalCurrency ?? out.currency, ic = inn.originalCurrency ?? inn.currency;
  const oa = out.originalAmount ?? out.amount, ia = inn.originalAmount ?? inn.amount;
  if (oc && ic && oc === ic) return cents(oa) === cents(ia) ? 0 : null;
  const gap = Math.abs(Math.abs(out.amount) - Math.abs(inn.amount));
  return gap <= Math.max(0.5, 0.03 * Math.abs(out.amount)) ? gap : null;
}

/** Returns [outgoingId, incomingId] pairs. Each booking is used once; the closest in date, then amount, wins. */
export function pairTransfers(txns: PairTxn[], maxDays = 5): [string, string][] {
  const outs = txns.filter((t) => t.amount > 0), ins = txns.filter((t) => t.amount < 0);
  const cand: { o: PairTxn; i: PairTxn; d: number; g: number }[] = [];
  for (const o of outs) for (const i of ins) {
    if (o.accountId === i.accountId) continue;
    const d = days(o.date, i.date);
    if (d > maxDays) continue;
    const g = amountGap(o, i);
    if (g !== null) cand.push({ o, i, d, g });
  }
  cand.sort((a, b) => a.d - b.d || a.g - b.g);
  const used = new Set<string>(), res: [string, string][] = [];
  for (const c of cand) {
    if (used.has(c.o.id) || used.has(c.i.id)) continue;
    used.add(c.o.id); used.add(c.i.id); res.push([c.o.id, c.i.id]);
  }
  return res;
}

/** "Revolut Bank UAB" -> "revolut". Too short or generic names are skipped so they cannot match ordinary merchants. */
export function brandOf(institution: string | null): string | null {
  const w = (institution ?? "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).find((x) => x && !["the", "de", "bank"].includes(x));
  return w && w.length >= 3 ? w : null;
}
/** Money paid to one's own other bank that is a cost, not a top-up. */
export const BANK_COSTS = /fee|kosten|abonnement|subscription|interest|rente|premium|metal|plan\b|ultra|plus\b|pro\b|card order|kaart/;
/** Same pattern for Postgres, where a word boundary is \y (\b means backspace there). */
export const BANK_COSTS_PG = BANK_COSTS.source.replace(/\\b/g, "\\y");

