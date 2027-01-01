import { pool } from "../db.js";

/** 30-day cash-flow projection from current cash plus predicted recurring inflows/outflows (no ML needed for v1). */
export async function forecast30d(userId: string) {
  const cash = await pool.query(
    "SELECT COALESCE(sum(available_balance),0) AS cash FROM accounts WHERE user_id=$1 AND type='depository' AND NOT hidden", [userId]);
  const ev = await pool.query(
    `SELECT predicted_next_date AS d, kind, description, average_amount AS amt FROM recurring_streams
     WHERE user_id=$1 AND is_active AND predicted_next_date BETWEEN current_date AND current_date+30 ORDER BY 1`, [userId]);
  let bal = Number(cash.rows[0].cash);
  const timeline = ev.rows.map((e) => {
    bal += (e.kind === "inflow" ? 1 : -1) * Number(e.amt);
    return { date: e.d, description: e.description, kind: e.kind, amount: Number(e.amt), projectedBalance: Math.round(bal * 100) / 100 };
  });
  return { startingCash: Number(cash.rows[0].cash), timeline, lowestProjected: Math.min(Number(cash.rows[0].cash), ...timeline.map((t) => t.projectedBalance)) };
}
