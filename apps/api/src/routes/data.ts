import type { FastifyInstance } from "fastify";
import { pool } from "../db.js";
import { requireUser } from "../lib/auth.js";
import { toBase } from "../lib/fx.js";
import { config } from "../config.js";
import { forecast30d } from "../services/forecast.js";
import { loadBills, today } from "../services/bills.js";
import { billTotals } from "../services/billsMerge.js";
import { ibanFromNoAccount } from "../services/payHelpers.js";

/** Years of personal transactions fit in this; the dashboard says so when a period does not (TXN_LIMIT in apps/web/src/metrics.ts). */
const MAX_TXNS = 10_000;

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
           COALESCE(-sum(amount) FILTER (WHERE amount<0 AND posted_date > current_date-$2::int),0)::float AS income,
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
      `SELECT id,posted_date,name,merchant_name,amount::float AS amount,${cat} AS category,pending,is_transfer FROM transactions
       WHERE user_id=$1 AND removed_at IS NULL AND ($3::date IS NULL OR posted_date<$3::date)
         AND ($4::text IS NULL OR ${cat}=$4) AND ($5::int IS NULL OR posted_date > current_date-$5::int)
       ORDER BY posted_date DESC, id LIMIT $2`,
      [req.userId, Math.min(Number(q.limit ?? 50), MAX_TXNS), q.before ?? null, q.category ?? null, q.days ? Number(q.days) : null])).rows;
  });

  // Priority #2: recurring bills/subscriptions and 30-day forecast.
  app.get("/recurring", async (req) =>
    (await pool.query("SELECT * FROM recurring_streams WHERE user_id=$1 AND is_active ORDER BY predicted_next_date", [req.userId])).rows);
  app.get("/forecast", async (req) => forecast30d(req.userId));

  // Upcoming bills: detected streams with the user's edits (hide / fix / add by hand) applied on top.
  const FREQS = ["WEEKLY", "BIWEEKLY", "SEMI_MONTHLY", "MONTHLY", "ANNUALLY"];
  const isDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
  const isAmount = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0 && n < 1e9;
  // Payee details typed in by hand: a plausible IBAN (letters/digits, spaces ignored) and a short reference. null clears.
  const cleanIban = (v: unknown): string | null | undefined => {
    if (v === null || v === "") return null;
    if (typeof v !== "string") return undefined;
    const no = ibanFromNoAccount(v); // Norwegian invoices print only the 11-digit account number
    if (no) return no;
    const x = v.replace(/\s/g, "").toUpperCase();
    return /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(x) ? x : undefined;
  };
  const cleanRef = (v: unknown): string | null | undefined => (v === null || v === "" ? null : typeof v === "string" && v.length <= 140 ? v.trim() : undefined);
  app.get("/bills", async (req) => {
    const days = Math.min(Math.max(Number((req.query as { days?: string }).days ?? 30) || 30, 1), 365);
    const all = await loadBills(req.userId);
    const end = new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);
    const visible = all.filter((b) => !b.hidden);
    const inRange = visible.filter((b) => b.overdue || b.nextDate <= end);
    // Paid in the last 10 days: done for now, listed apart so they can still be found.
    const paid = visible.filter((b) => b.paidRecently).sort((a, b) => (b.lastPaid ?? "").localeCompare(a.lastPaid ?? ""));
    // Automatic payments are listed apart: the money still leaves (and stays in the forecast) but there is nothing to pay by hand.
    return { currency: config.BASE_CURRENCY, days,
      bills: inRange.filter((b) => !b.automatic && !b.paidRecently), automatic: inRange.filter((b) => b.automatic), paid, hidden: all.filter((b) => b.hidden),
      totals: { next7: billTotals(all, today(), 7), next30: billTotals(all, today(), 30) } };
  });
  app.post("/bills", async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const currency = String(b.currency ?? config.BASE_CURRENCY).toUpperCase();
    if (typeof b.name !== "string" || !b.name.trim() || b.name.length > 80 || !isAmount(b.amount) || !FREQS.includes(String(b.frequency))
      || !isDate(b.nextDate) || !/^[A-Z]{3}$/.test(currency)) return reply.code(400).send({ error: "name, amount, frequency, nextDate (YYYY-MM-DD) required" });
    const iban = cleanIban(b.payeeIban ?? null), ref = cleanRef(b.payeeReference ?? null);
    if (iban === undefined || ref === undefined) return reply.code(400).send({ error: "invalid payee IBAN or reference" });
    const r = await pool.query(
      `INSERT INTO bill_overrides(user_id,name,amount,currency,frequency,next_date,is_subscription,payee_iban,payee_reference) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [req.userId, b.name.trim(), b.amount, currency, b.frequency, b.nextDate, b.isSubscription === true, iban, ref]);
    return reply.code(201).send({ id: `manual:${r.rows[0].id}` });
  });
  // Detected bills are keyed by stream id, hand-added ones by "manual:<uuid>". Send null to clear an override.
  app.patch("/bills/:id", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const b = (req.body ?? {}) as Record<string, unknown>;
    const has = (k: string) => Object.prototype.hasOwnProperty.call(b, k);
    if ((has("amount") && b.amount !== null && !isAmount(b.amount)) || (has("nextDate") && b.nextDate !== null && !isDate(b.nextDate))
      || (has("hidden") && typeof b.hidden !== "boolean") || (has("automatic") && b.automatic !== null && typeof b.automatic !== "boolean") || (has("variableAmount") && b.variableAmount !== null && typeof b.variableAmount !== "boolean") || (has("name") && (typeof b.name !== "string" || !b.name.trim() || b.name.length > 80))
      || (has("frequency") && !FREQS.includes(String(b.frequency)))
      || (has("payeeIban") && cleanIban(b.payeeIban) === undefined) || (has("payeeReference") && cleanRef(b.payeeReference) === undefined)) return reply.code(400).send({ error: "invalid field" });
    const iban = has("payeeIban") ? cleanIban(b.payeeIban) : null, ref = has("payeeReference") ? cleanRef(b.payeeReference) : null;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (id.startsWith("manual:")) {
      if (!uuid.test(id.slice(7))) return reply.code(404).send({ error: "not found" });
      const r = await pool.query(
        `UPDATE bill_overrides SET hidden=COALESCE($3,hidden), amount=COALESCE($4,amount), next_date=COALESCE($5,next_date),
           name=COALESCE($6,name), frequency=COALESCE($7,frequency),
           payee_iban=CASE WHEN $8 THEN $9 ELSE payee_iban END, payee_reference=CASE WHEN $10 THEN $11 ELSE payee_reference END,
           automatic=CASE WHEN $12 THEN $13 ELSE automatic END, variable_amount=CASE WHEN $14 THEN $15 ELSE variable_amount END, updated_at=now()
         WHERE id=$1 AND user_id=$2 AND stream_key IS NULL`,
        [id.slice(7), req.userId, has("hidden") ? b.hidden : null, b.amount ?? null, b.nextDate ?? null, has("name") ? String(b.name).trim() : null, b.frequency ?? null,
         has("payeeIban"), iban, has("payeeReference"), ref, has("automatic"), b.automatic ?? null, has("variableAmount"), b.variableAmount ?? null]);
      return r.rowCount ? { ok: true } : reply.code(404).send({ error: "not found" });
    }
    const known = await pool.query("SELECT native_currency FROM recurring_streams WHERE user_id=$1 AND plaid_stream_id=$2", [req.userId, id]);
    if (!known.rowCount) return reply.code(404).send({ error: "not found" });
    // A typed amount is in the bill's own currency unless the caller says it is in the reporting currency.
    const native: string = known.rows[0].native_currency ?? config.BASE_CURRENCY;
    if (has("currency") && b.currency !== native && b.currency !== config.BASE_CURRENCY) return reply.code(400).send({ error: "invalid currency" });
    const currency = has("currency") ? b.currency : native;
    await pool.query(
      `INSERT INTO bill_overrides(user_id,stream_key,hidden,amount,next_date,currency,payee_iban,payee_reference,automatic,variable_amount) VALUES ($1,$2,COALESCE($3,false),$4,$5,$6,$10,$11,$15,$17)
       ON CONFLICT (user_id, stream_key) WHERE stream_key IS NOT NULL DO UPDATE SET
         hidden=CASE WHEN $7 THEN EXCLUDED.hidden ELSE bill_overrides.hidden END,
         amount=CASE WHEN $8 THEN EXCLUDED.amount ELSE bill_overrides.amount END,
         next_date=CASE WHEN $9 THEN EXCLUDED.next_date ELSE bill_overrides.next_date END,
         currency=CASE WHEN $8 THEN EXCLUDED.currency ELSE bill_overrides.currency END,
         payee_iban=CASE WHEN $12 THEN EXCLUDED.payee_iban ELSE bill_overrides.payee_iban END,
         payee_reference=CASE WHEN $13 THEN EXCLUDED.payee_reference ELSE bill_overrides.payee_reference END,
         automatic=CASE WHEN $14 THEN EXCLUDED.automatic ELSE bill_overrides.automatic END,
         variable_amount=CASE WHEN $16 THEN EXCLUDED.variable_amount ELSE bill_overrides.variable_amount END, updated_at=now()`,
      [req.userId, id, has("hidden") ? b.hidden : null, b.amount ?? null, b.nextDate ?? null, currency, has("hidden"), has("amount"), has("nextDate"),
       iban, ref, has("payeeIban"), has("payeeReference"), has("automatic"), has("automatic") ? b.automatic : null, has("variableAmount"), b.variableAmount ?? null]);
    // Price alerts already shown for this bill are answered by the mark, so they go too.
    if (b.variableAmount === true) await pool.query("UPDATE alerts SET read_at=now() WHERE user_id=$1 AND type='price_increase' AND read_at IS NULL AND starts_with(dedupe_key, 'price:' || $2 || ':')", [req.userId, id]);
    return { ok: true };
  });
  app.delete("/bills/:id", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!id.startsWith("manual:")) return reply.code(400).send({ error: "detected bills can only be hidden" });
    if (!/^[0-9a-f-]{36}$/i.test(id.slice(7))) return reply.code(404).send({ error: "not found" });
    const r = await pool.query("DELETE FROM bill_overrides WHERE id=$1 AND user_id=$2 AND stream_key IS NULL", [id.slice(7), req.userId]);
    return r.rowCount ? reply.code(204).send() : reply.code(404).send({ error: "not found" });
  });

  app.get("/alerts", async (req) =>
    (await pool.query("SELECT * FROM alerts WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50", [req.userId])).rows);
  app.post("/alerts/:id/read", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return reply.code(404).send({ error: "not found" });
    const r = await pool.query("UPDATE alerts SET read_at=COALESCE(read_at,now()) WHERE id=$1 AND user_id=$2", [id, req.userId]);
    return r.rowCount ? { ok: true } : reply.code(404).send({ error: "not found" });
  });
}
