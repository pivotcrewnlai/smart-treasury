import type { FastifyInstance } from "fastify";
import { pool } from "../db.js";
import { requireUser } from "../lib/auth.js";
import { forecast30d } from "../services/forecast.js";

// Read-only views for the dashboard. Every query is scoped by req.userId.
export async function dataRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireUser);

  app.get("/items", async (req) =>
    (await pool.query("SELECT id,institution_name,status,last_error_code,last_synced_at FROM plaid_items WHERE user_id=$1", [req.userId])).rows);

  app.get("/accounts", async (req) =>
    (await pool.query(
      "SELECT id,name,mask,type,subtype,current_balance,available_balance FROM accounts WHERE user_id=$1 AND NOT hidden ORDER BY type,name",
      [req.userId])).rows);

  // Priority #1: where is my money going? Spend by category for the last N days (transfers excluded).
  app.get("/spending/summary", async (req) => {
    const days = Math.min(Number((req.query as { days?: string }).days ?? 30), 365);
    return (await pool.query(
      `SELECT COALESCE(user_category, category_primary, 'UNCATEGORIZED') AS category, sum(amount)::float AS total, count(*)::int AS n
       FROM transactions WHERE user_id=$1 AND removed_at IS NULL AND NOT is_transfer AND amount>0
         AND posted_date >= current_date - $2::int GROUP BY 1 ORDER BY total DESC`, [req.userId, days])).rows;
  });

  app.get("/transactions", async (req) => {
    const q = req.query as { limit?: string; before?: string };
    return (await pool.query(
      `SELECT id,posted_date,name,merchant_name,amount,category_primary,pending FROM transactions
       WHERE user_id=$1 AND removed_at IS NULL AND ($3::date IS NULL OR posted_date<$3::date)
       ORDER BY posted_date DESC, id LIMIT $2`, [req.userId, Math.min(Number(q.limit ?? 50), 200), q.before ?? null])).rows;
  });

  // Priority #2: recurring bills/subscriptions and 30-day forecast.
  app.get("/recurring", async (req) =>
    (await pool.query("SELECT * FROM recurring_streams WHERE user_id=$1 AND is_active ORDER BY predicted_next_date", [req.userId])).rows);
  app.get("/forecast", async (req) => forecast30d(req.userId));

  app.get("/alerts", async (req) =>
    (await pool.query("SELECT * FROM alerts WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50", [req.userId])).rows);
}
