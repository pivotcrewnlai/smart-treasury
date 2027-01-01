import { pool } from "../db.js";
import { toBase } from "../lib/fx.js";
import { occurrences } from "./billsMerge.js";
import { buildSeries, dailyAverage, lowest, WARN_BELOW } from "./forecastMath.js";
import { loadBills, today } from "./bills.js";

/**
 * Usual everyday spending per day (reporting currency): the last 90 days of spending on checking accounts, leaving out transfers and anything
 * that is a detected recurring bill (those are already in the bills list, so counting them again would double up).
 */
async function everydayPerDay(userId: string, t: string): Promise<number> {
  const r = await pool.query(
    `SELECT COALESCE(sum(t.amount),0)::float AS total, to_char(min(t.posted_date),'YYYY-MM-DD') AS first
     FROM transactions t JOIN accounts a ON a.id=t.account_id
     WHERE t.user_id=$1 AND a.type='depository' AND t.amount>0 AND NOT t.pending AND NOT t.is_transfer AND t.removed_at IS NULL
       AND t.posted_date >= current_date-90
       AND NOT EXISTS (SELECT 1 FROM recurring_streams s WHERE s.user_id=t.user_id AND s.account_id=t.account_id AND s.kind='outflow'
                         AND s.description = COALESCE(t.merchant_name,t.name))`, [userId]);
  return dailyAverage(r.rows[0].total, r.rows[0].first, t);
}

/** 30-day cash-flow projection: cash now (in the reporting currency) plus recurring inflows and the merged bills, and a second line that also subtracts usual everyday spending. */
export async function forecast30d(userId: string) {
  const accts = await pool.query(
    "SELECT available_balance::float AS b, iso_currency FROM accounts WHERE user_id=$1 AND type='depository' AND NOT hidden AND available_balance IS NOT NULL", [userId]);
  let cash = 0, skippedAccounts = 0;
  for (const a of accts.rows) {
    const v = await toBase(a.b, a.iso_currency);
    if (v === null) skippedAccounts++; else cash += Number(v);
  }
  const t = today(), end = new Date(Date.parse(`${t}T00:00:00Z`) + 30 * 864e5).toISOString().slice(0, 10);
  const events: { date: string; description: string; kind: "inflow" | "outflow"; amount: number }[] = [];
  for (const b of await loadBills(userId)) {
    if (b.hidden || b.amountBase === null) continue;
    for (const d of occurrences(b.overdue ? t : b.nextDate, b.frequency, t, end)) events.push({ date: d, description: b.name, kind: "outflow", amount: b.amountBase });
  }
  const inflows = await pool.query(
    `SELECT description, average_amount::float AS amt, frequency, to_char(predicted_next_date,'YYYY-MM-DD') AS d
     FROM recurring_streams WHERE user_id=$1 AND kind='inflow' AND is_active AND predicted_next_date IS NOT NULL`, [userId]);
  for (const i of inflows.rows) for (const d of occurrences(i.d, i.frequency, t, end)) events.push({ date: d, description: i.description, kind: "inflow", amount: i.amt });
  events.sort((a, b) => a.date.localeCompare(b.date));
  let bal = cash;
  const timeline = events.map((e) => {
    bal += (e.kind === "inflow" ? 1 : -1) * e.amount;
    return { ...e, projectedBalance: Math.round(bal * 100) / 100 };
  });
  const everyday = await everydayPerDay(userId, t);
  const series = buildSeries(cash, events, everyday, t, 30);
  return { startingCash: Math.round(cash * 100) / 100, skippedAccounts, timeline,
    lowestProjected: Math.min(Math.round(cash * 100) / 100, ...timeline.map((x) => x.projectedBalance)),
    everydayPerDay: everyday, series, lowestCertain: lowest(series, "certain"), lowestRealistic: lowest(series, "realistic"), warnBelow: WARN_BELOW };
}
