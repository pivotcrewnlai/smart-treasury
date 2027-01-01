import type { FastifyInstance } from "fastify";
import { pool } from "../db.js";
import { requireUser } from "../lib/auth.js";
import { toBase } from "../lib/fx.js";
import { config } from "../config.js";
import { forecast30d } from "../services/forecast.js";

// Read-only views for the dashboard. Every query is scoped by req.userId.
export async function dataRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireUser);

  app.get("/items", async (req) =>
    (await pool.query("SELECT id,institution_name,provider,aspsp_country,status,last_error_code,last_synced_at,consent_expires_at,next_background_at,rate_limited_until FROM plaid_items WHERE user_id=$1", [req.userId])).rows);

  app.get("/accounts", async (req) => {
    const rows = (await pool.query(
      "SELECT id,item_id,name,mask,type,subtype,iso_currency,current_balance::float AS current_balance,available_balance::float AS available_balance,updated_at FROM accounts WHERE user_id=$1 AND NOT hidden ORDER BY type,name",
      [req.userId])).rows;
    // Balances stay in the account's own currency; current_balance_base is the same amount in BASE_CURRENCY (null if no rate).
    return Promise.all(rows.map(async (a) => {
      const v = await toBase(a.current_balance, a.iso_currency);
      return { ...a, current_balance_base: v === null ? null : Number(v) };
    }));
  });

  // Net worth in one currency: assets minus credit/loan balances, each converted at today's ECB rate.
  app.get("/networth", async (req) => {
    const rows = (await pool.query(
      "SELECT type,iso_currency,current_balance::float AS b FROM accounts WHERE user_id=$1 AND NOT hidden AND current_balance IS NOT NULL", [req.userId])).rows;
    let total = 0, skipped = 0;
    for (const r of rows) {
      const v = await toBase(r.b, r.iso_currency);
      if (v === null) { skipped++; continue; }
      total += (r.type === "credit" || r.type === "loan" ? -1 : 1) * Number(v);
    }
    return { currency: config.BASE_CURRENCY, total: Math.round(total * 100) / 100, accounts_without_rate: skipped };
  });

  // Priority #1: where is my money going? Spend by category for the last N days (transfers excluded).
  app.get("/spending/summary", async (req) => {
    const days = Math.min(Number((req.query as { days?: string }).days ?? 30), 365);
    return (await pool.query(
      `SELECT COALESCE(user_category, category_primary, 'UNCATEGORIZED') AS category, sum(amount)::float AS total, count(*)::int AS n
       FROM transactions WHERE user_id=$1 AND removed_at IS NULL AND NOT is_transfer AND amount>0
         AND posted_date >= current_date - $2::int GROUP BY 1 ORDER BY total DESC`, [req.userId, days])).rows;
  });

  // Everything the spending view needs in one call: totals vs the previous period, category split,
  // daily trend (zero-filled), top merchants and the biggest single purchases. Transfers are excluded.
  app.get("/spending/overview", async (req) => {
    const days = Math.max(1, Math.min(Number((req.query as { days?: string }).days ?? 30) || 30, 365));
    const base = `FROM transactions WHERE user_id=$1 AND removed_at IS NULL AND NOT is_transfer`;
    const cat = `COALESCE(user_category, category_primary, 'UNCATEGORIZED')`;
    const [tot, cats, daily, merchants, biggest] = await Promise.all([
      pool.query(
        `SELECT
           COALESCE(sum(amount) FILTER (WHERE amount>0 AND posted_date >  current_date-$2::int),0)::float AS spend,
           COALESCE(sum(amount) FILTER (WHERE amount>0 AND posted_date <= current_date-$2::int),0)::float AS prior_spend,
           COALESCE(-sum(amount) FILTER (WHERE amount<0 AND category_primary='INCOME' AND posted_date > current_date-$2::int),0)::float AS income,
           count(*) FILTER (WHERE amount>0 AND posted_date > current_date-$2::int)::int AS n
         ${base} AND posted_date > current_date-2*$2::int`, [req.userId, days]),
      pool.query(
        `SELECT ${cat} AS category,
           COALESCE(sum(amount) FILTER (WHERE posted_date > current_date-$2::int),0)::float AS total,
           COALESCE(sum(amount) FILTER (WHERE posted_date <= current_date-$2::int),0)::float AS prior_total,
           count(*) FILTER (WHERE posted_date > current_date-$2::int)::int AS n
         ${base} AND amount>0 AND posted_date > current_date-2*$2::int
         GROUP BY 1 HAVING count(*) FILTER (WHERE posted_date > current_date-$2::int) > 0 ORDER BY total DESC`, [req.userId, days]),
      pool.query(
        `SELECT to_char(d::date,'YYYY-MM-DD') AS date, COALESCE(sum(t.amount),0)::float AS total
         FROM generate_series(current_date-($2::int-1), current_date, '1 day') d
         LEFT JOIN transactions t ON t.posted_date=d::date AND t.user_id=$1 AND t.removed_at IS NULL AND NOT t.is_transfer AND t.amount>0
         GROUP BY d ORDER BY d`, [req.userId, days]),
      pool.query(
        `SELECT COALESCE(merchant_name,name) AS merchant, sum(amount)::float AS total, count(*)::int AS n
         ${base} AND amount>0 AND posted_date > current_date-$2::int GROUP BY 1 ORDER BY total DESC LIMIT 8`, [req.userId, days]),
      pool.query(
        `SELECT id,posted_date,COALESCE(merchant_name,name) AS merchant,amount::float AS amount,${cat} AS category
         ${base} AND amount>0 AND posted_date > current_date-$2::int ORDER BY amount DESC LIMIT 5`, [req.userId, days]),
    ]);
    const t = tot.rows[0];
    return { days, ...t, categories: cats.rows, daily: daily.rows, merchants: merchants.rows, biggest: biggest.rows };
  });

  app.get("/transactions", async (req) => {
    const q = req.query as { limit?: string; before?: string; category?: string; days?: string };
    const cat = `COALESCE(user_category, category_primary, 'UNCATEGORIZED')`;
    return (await pool.query(
      `SELECT id,posted_date,name,merchant_name,amount::float AS amount,${cat} AS category,pending FROM transactions
       WHERE user_id=$1 AND removed_at IS NULL AND ($3::date IS NULL OR posted_date<$3::date)
         AND ($4::text IS NULL OR ${cat}=$4) AND ($5::int IS NULL OR posted_date > current_date-$5::int)
       ORDER BY posted_date DESC, id LIMIT $2`,
      [req.userId, Math.min(Number(q.limit ?? 50), 200), q.before ?? null, q.category ?? null, q.days ? Number(q.days) : null])).rows;
  });

  // Priority #2: recurring bills/subscriptions and 30-day forecast.
  app.get("/recurring", async (req) =>
    (await pool.query("SELECT * FROM recurring_streams WHERE user_id=$1 AND is_active ORDER BY predicted_next_date", [req.userId])).rows);
  app.get("/forecast", async (req) => forecast30d(req.userId));

  app.get("/alerts", async (req) =>
    (await pool.query("SELECT * FROM alerts WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50", [req.userId])).rows);
}
