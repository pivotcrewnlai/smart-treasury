import { pool } from "../db.js";
import { toBase } from "../lib/fx.js";
import { occurrences } from "./billsMerge.js";
import { loadBills, today } from "./bills.js";

/** 30-day cash-flow projection: cash now (in the reporting currency) plus predicted recurring inflows and the merged bills (no ML needed for v1). */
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
  return { startingCash: Math.round(cash * 100) / 100, skippedAccounts, timeline,
    lowestProjected: Math.min(Math.round(cash * 100) / 100, ...timeline.map((x) => x.projectedBalance)) };
}
