import { pool } from "../db.js";
import { plaid } from "../lib/plaid.js";

/** Pull Plaid's recurring streams (bills, subscriptions, income) and upsert them. */
export async function refreshRecurring(userId: string, accessToken: string) {
  const { data } = await plaid.transactionsRecurringGet({ access_token: accessToken });
  const accounts = await pool.query("SELECT id, plaid_account_id FROM accounts WHERE user_id=$1", [userId]);
  const byPlaid = new Map<string, string>(accounts.rows.map((a) => [a.plaid_account_id, a.id]));
  const streams = [
    ...data.inflow_streams.map((s) => ({ s, kind: "inflow" as const })),
    ...data.outflow_streams.map((s) => ({ s, kind: "outflow" as const })),
  ];
  for (const { s, kind } of streams) {
    const accountId = byPlaid.get(s.account_id);
    if (!accountId) continue;
    await pool.query(
      `INSERT INTO recurring_streams(user_id,account_id,plaid_stream_id,kind,description,merchant_name,frequency,
         average_amount,last_amount,last_date,predicted_next_date,is_active,is_subscription,updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,now())
       ON CONFLICT (plaid_stream_id) DO UPDATE SET description=EXCLUDED.description, frequency=EXCLUDED.frequency,
         average_amount=EXCLUDED.average_amount, last_amount=EXCLUDED.last_amount, last_date=EXCLUDED.last_date,
         predicted_next_date=EXCLUDED.predicted_next_date, is_active=EXCLUDED.is_active, updated_at=now()`,
      [userId, accountId, s.stream_id, kind, s.description, s.merchant_name, s.frequency,
       Math.abs(s.average_amount?.amount ?? 0), s.last_amount?.amount ?? null, s.last_date, s.predicted_next_date ?? null,
       s.is_active, kind === "outflow" && (s.personal_finance_category?.primary ?? "").includes("ENTERTAINMENT")]);
  }
}
