import { pool } from "../db.js";
import { config } from "../config.js";
import { toBase } from "../lib/fx.js";
import { priceAlert, suggestTopUp } from "./billsMerge.js";

/** Threshold in the reporting currency (BASE_CURRENCY), so a NOK account is compared as its EUR equivalent. */
const LOW_BALANCE_DEFAULT = 100;

/** Rule-based alerts. Deduped by dedupe_key so repeated syncs don't spam. */
export async function evaluateAlerts(userId: string) {
  // Low balance: depository accounts under threshold, or under the next 7 days of known bills.
  const low = await pool.query(
    `SELECT a.id, a.name, a.available_balance, a.iso_currency,
            COALESCE((SELECT sum(r.average_amount) FROM recurring_streams r
                      WHERE r.account_id=a.id AND r.kind='outflow' AND r.is_active
                        AND r.predicted_next_date BETWEEN current_date AND current_date+7),0) AS due_7d
     FROM accounts a WHERE a.user_id=$1 AND a.type='depository' AND NOT a.hidden`, [userId]);
  const balances: { name: string; base: number }[] = [];
  for (const a of low.rows) {
    const b = await toBase(a.available_balance ?? 0, a.iso_currency);
    if (b !== null) balances.push({ name: a.name, base: Number(b) });
  }
  for (const a of low.rows) {
    const bal = await toBase(a.available_balance ?? 0, a.iso_currency);
    const due = await toBase(a.due_7d, a.iso_currency);
    if (bal === null || due === null) continue; // no exchange rate right now: skip rather than compare unlike currencies
    if (Number(bal) < LOW_BALANCE_DEFAULT || Number(bal) < Number(due)) {
      const cur = a.iso_currency ?? config.BASE_CURRENCY;
      const short = Number(due) - Number(bal);
      const tip = short > 0 ? suggestTopUp(short, a.name, balances, LOW_BALANCE_DEFAULT, config.BASE_CURRENCY) : "";
      await pool.query(
        `INSERT INTO alerts(user_id,type,severity,title,body,dedupe_key) VALUES ($1,'low_balance','warning',$2,$3,$4)
         ON CONFLICT (user_id,dedupe_key) DO NOTHING`,
        [userId, `Low balance: ${a.name}`, `Available ${cur} ${Number(a.available_balance ?? 0).toFixed(2)}; bills due in 7 days: ${Number(a.due_7d).toFixed(2)}.${tip}`,
         `low:${a.id}:${new Date().toISOString().slice(0, 10)}`]);
    }
  }
  // Bank access (PSD2 consent) ends soon: one alert per connection and expiry date, so a reconnect (new date) can alert again.
  const exp = await pool.query(
    `SELECT id, institution_name, consent_expires_at,
            GREATEST(0, ceil(extract(epoch FROM consent_expires_at - now())/86400))::int AS days
     FROM plaid_items WHERE user_id=$1 AND provider='enable_banking' AND status<>'needs_reauth'
       AND consent_expires_at IS NOT NULL AND consent_expires_at <= now() + interval '14 days'`, [userId]);
  for (const e of exp.rows) {
    await pool.query(
      `INSERT INTO alerts(user_id,type,severity,title,body,dedupe_key) VALUES ($1,'reauth_needed',$2,$3,$4,$5)
       ON CONFLICT (user_id,dedupe_key) DO NOTHING`,
      [userId, e.days <= 7 ? "warning" : "info", `${e.institution_name}: bank access ends in ${e.days} day${e.days === 1 ? "" : "s"}`,
       "Reconnect this bank from Your banks before then so syncing continues.", `consent:${e.id}:${new Date(e.consent_expires_at).toISOString().slice(0, 10)}`]);
  }
  // Unusual transaction: new outflow > 3x the user's median outflow in that category (last 90d) and > $50.
  const odd = await pool.query(
    `WITH recent AS (
       SELECT t.* FROM transactions t WHERE t.user_id=$1 AND t.removed_at IS NULL AND NOT t.pending
         AND NOT t.is_transfer AND t.amount>50 AND t.posted_date>=current_date-3),
     med AS (
       SELECT category_primary, percentile_cont(0.5) WITHIN GROUP (ORDER BY amount) AS m
       FROM transactions WHERE user_id=$1 AND amount>0 AND NOT is_transfer AND posted_date>=current_date-90 GROUP BY 1)
     SELECT r.id, r.name, r.amount FROM recent r JOIN med USING (category_primary) WHERE r.amount > 3*med.m`, [userId]);
  for (const t of odd.rows) {
    await pool.query(
      `INSERT INTO alerts(user_id,type,severity,title,body,dedupe_key) VALUES ($1,'unusual_txn','info',$2,$3,$4)
       ON CONFLICT (user_id,dedupe_key) DO NOTHING`,
      [userId, "Unusual transaction", `${t.name}: ${Number(t.amount).toFixed(2)} is well above your normal for this category.`, `odd:${t.id}`]);
  }
  // Price increase: a recurring payment went up more than 3% over the three before it. Not for bills the user has hidden or marked as varying with use.
  const up = await pool.query(
    `SELECT r.plaid_stream_id AS key, r.description AS name, r.frequency, r.price_prior::float AS prior, r.price_latest::float AS latest, r.price_currency AS currency, to_char(r.price_since,'YYYY-MM-DD') AS since
     FROM recurring_streams r LEFT JOIN bill_overrides o ON o.user_id=r.user_id AND o.stream_key=r.plaid_stream_id
     WHERE r.user_id=$1 AND r.kind='outflow' AND r.is_active AND r.price_since IS NOT NULL AND NOT COALESCE(o.hidden,false) AND NOT COALESCE(o.variable_amount,false)`, [userId]);
  for (const r of up.rows) {
    const a = priceAlert(r);
    await pool.query(
      `INSERT INTO alerts(user_id,type,severity,title,body,dedupe_key) VALUES ($1,'price_increase','info',$2,$3,$4)
       ON CONFLICT (user_id,dedupe_key) DO NOTHING`, [userId, a.title, a.body, a.dedupeKey]);
  }
}
