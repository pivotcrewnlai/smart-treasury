import type { FastifyInstance } from "fastify";
import { pool } from "../db.js";
import { requireUser } from "../lib/auth.js";
import { config } from "../config.js";
import { checkPayment, confirmMatches, normalizeIban, DRAFT_TTL_MINUTES, HARD_MAX_PER_DAY, HARD_MAX_PER_PAYMENT, PAYEE_COOLING_OFF_HOURS, type Settings } from "../services/paymentRules.js";

/**
 * Payments with a confirmation step. Nothing here talks to a bank: no payment provider is connected yet, so a confirmed
 * payment is logged as "failed: no provider". The only way to "prepare" is a saved payee within the limits.
 */
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function loadSettings(userId: string): Promise<Settings | null> {
  const r = (await pool.query("SELECT enabled, max_per_payment::float AS mp, max_per_day::float AS md FROM payment_settings WHERE user_id=$1", [userId])).rows[0];
  return r ? { enabled: r.enabled, maxPerPayment: r.mp, maxPerDay: r.md } : null;
}

export async function payRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireUser);

  app.get("/pay/settings", async (req) => {
    const s = await loadSettings(req.userId);
    return { serverEnabled: config.PAYMENTS_ENABLED === "true", enabled: s?.enabled ?? false, maxPerPayment: s?.maxPerPayment ?? 250, maxPerDay: s?.maxPerDay ?? 500,
      hardMaxPerPayment: HARD_MAX_PER_PAYMENT, hardMaxPerDay: HARD_MAX_PER_DAY, currency: config.BASE_CURRENCY, providerConnected: false };
  });
  app.patch("/pay/settings", async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const num = (v: unknown, max: number) => (typeof v === "number" && Number.isFinite(v) && v > 0 && v <= max ? v : undefined);
    const enabled = b.enabled === undefined ? undefined : typeof b.enabled === "boolean" ? b.enabled : null;
    const mp = b.maxPerPayment === undefined ? undefined : num(b.maxPerPayment, HARD_MAX_PER_PAYMENT);
    const md = b.maxPerDay === undefined ? undefined : num(b.maxPerDay, HARD_MAX_PER_DAY);
    if (enabled === null || (b.maxPerPayment !== undefined && mp === undefined) || (b.maxPerDay !== undefined && md === undefined))
      return reply.code(400).send({ error: `limits must be positive and at most ${HARD_MAX_PER_PAYMENT} per payment and ${HARD_MAX_PER_DAY} per day` });
    await pool.query(
      `INSERT INTO payment_settings(user_id,enabled,max_per_payment,max_per_day) VALUES ($1,COALESCE($2,false),COALESCE($3,250),COALESCE($4,500))
       ON CONFLICT (user_id) DO UPDATE SET enabled=COALESCE($2,payment_settings.enabled), max_per_payment=COALESCE($3,payment_settings.max_per_payment),
         max_per_day=COALESCE($4,payment_settings.max_per_day), updated_at=now()`,
      [req.userId, enabled ?? null, mp ?? null, md ?? null]);
    return { ok: true };
  });

  app.get("/pay/payees", async (req) =>
    (await pool.query("SELECT id, name, iban, usable_after, (usable_after<=now()) AS usable FROM payees WHERE user_id=$1 ORDER BY name", [req.userId])).rows);
  app.post("/pay/payees", async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const iban = normalizeIban(b.iban);
    if (typeof b.name !== "string" || !b.name.trim() || b.name.length > 80 || !iban) return reply.code(400).send({ error: "name and a valid IBAN are required" });
    const r = await pool.query(
      `INSERT INTO payees(user_id,name,iban,usable_after) VALUES ($1,$2,$3, now() + make_interval(hours => $4))
       ON CONFLICT (user_id, iban) DO NOTHING RETURNING id`, [req.userId, b.name.trim(), iban, PAYEE_COOLING_OFF_HOURS]);
    return r.rowCount ? reply.code(201).send({ id: r.rows[0].id, coolingOffHours: PAYEE_COOLING_OFF_HOURS }) : reply.code(409).send({ error: "payee already saved" });
  });
  app.delete("/pay/payees/:id", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!uuid.test(id)) return reply.code(404).send({ error: "not found" });
    const used = await pool.query("SELECT 1 FROM payment_drafts WHERE payee_id=$1 LIMIT 1", [id]);
    if (used.rowCount) return reply.code(409).send({ error: "payee has payment history and is kept for the log" });
    const r = await pool.query("DELETE FROM payees WHERE id=$1 AND user_id=$2", [id, req.userId]);
    return r.rowCount ? reply.code(204).send() : reply.code(404).send({ error: "not found" });
  });

  app.get("/pay/drafts", async (req) =>
    (await pool.query(
      `SELECT d.id, d.amount::float AS amount, d.currency, d.reference, d.status, d.error, d.created_at, d.expires_at, p.name AS payee, right(p.iban,4) AS iban_last4
       FROM payment_drafts d JOIN payees p ON p.id=d.payee_id WHERE d.user_id=$1 ORDER BY d.created_at DESC LIMIT 100`, [req.userId])).rows);

  // Step 1: check the rules and record a draft. Refused attempts are returned with the reason, and not stored as drafts.
  app.post("/pay/drafts", async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const payeeId = typeof b.payeeId === "string" && uuid.test(b.payeeId) ? b.payeeId : null;
    const payee = payeeId ? (await pool.query("SELECT id, usable_after FROM payees WHERE id=$1 AND user_id=$2", [payeeId, req.userId])).rows[0] : null;
    const today = (await pool.query(
      `SELECT COALESCE(sum(amount),0)::float AS t FROM payment_drafts WHERE user_id=$1 AND created_at >= date_trunc('day', now())
         AND (status IN ('confirmed','sent') OR (status='prepared' AND expires_at > now()))`, [req.userId])).rows[0].t as number;
    const verdict = checkPayment({ globalEnabled: config.PAYMENTS_ENABLED === "true", settings: await loadSettings(req.userId),
      payee: payee ? { usableAfter: payee.usable_after } : null, amount: b.amount, currency: String(b.currency ?? config.BASE_CURRENCY).toUpperCase(),
      baseCurrency: config.BASE_CURRENCY, reference: b.reference ?? null, alreadyToday: today, now: new Date() });
    if (!verdict.ok) return reply.code(422).send({ error: verdict.reason });
    const r = await pool.query(
      `INSERT INTO payment_drafts(user_id,payee_id,amount,currency,reference,status,expires_at) VALUES ($1,$2,$3,$4,$5,'prepared', now() + make_interval(mins => $6)) RETURNING id, expires_at`,
      [req.userId, payeeId, b.amount, config.BASE_CURRENCY, (b.reference as string | null) ?? null, DRAFT_TTL_MINUTES]);
    return reply.code(201).send({ id: r.rows[0].id, expiresAt: r.rows[0].expires_at, needsConfirm: "repeat the amount and the last 4 characters of the payee IBAN" });
  });

  // Step 2: the user repeats amount + IBAN tail. With no provider connected the draft ends as "failed" and nothing is sent anywhere.
  app.post("/pay/drafts/:id/confirm", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!uuid.test(id)) return reply.code(404).send({ error: "not found" });
    const d = (await pool.query(
      `SELECT d.id, d.amount::float AS amount, d.status, (d.expires_at > now()) AS live, p.iban FROM payment_drafts d JOIN payees p ON p.id=d.payee_id
       WHERE d.id=$1 AND d.user_id=$2`, [id, req.userId])).rows[0];
    if (!d) return reply.code(404).send({ error: "not found" });
    if (d.status !== "prepared") return reply.code(409).send({ error: `draft is ${d.status}` });
    if (!d.live) { await pool.query("UPDATE payment_drafts SET status='expired' WHERE id=$1", [id]); return reply.code(409).send({ error: "draft expired, prepare it again" }); }
    if (config.PAYMENTS_ENABLED !== "true" || !(await loadSettings(req.userId))?.enabled) return reply.code(422).send({ error: "Payments are switched off." });
    if (!confirmMatches(d, (req.body ?? {}) as Record<string, unknown>)) return reply.code(422).send({ error: "amount or IBAN ending does not match" });
    // Atomic claim: only one concurrent confirm can move a draft out of 'prepared' (matters once a real provider is attached).
    const claimed = await pool.query("UPDATE payment_drafts SET status='failed', confirmed_at=now(), error='No payment provider is connected yet, nothing was sent.' WHERE id=$1 AND user_id=$2 AND status='prepared'", [id, req.userId]);
    if (!claimed.rowCount) return reply.code(409).send({ error: "draft is no longer prepared" });
    return reply.code(202).send({ status: "failed", error: "No payment provider is connected yet, nothing was sent." });
  });
  app.post("/pay/drafts/:id/cancel", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!uuid.test(id)) return reply.code(404).send({ error: "not found" });
    const r = await pool.query("UPDATE payment_drafts SET status='cancelled' WHERE id=$1 AND user_id=$2 AND status='prepared'", [id, req.userId]);
    return r.rowCount ? { ok: true } : reply.code(404).send({ error: "not found or not cancellable" });
  });
}
