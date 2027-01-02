import type { FastifyInstance } from "fastify";
import { pool } from "../db.js";
import { requireUser } from "../lib/auth.js";
import { config } from "../config.js";
import { normalizeIban } from "../services/paymentRules.js";
import { payLink } from "../lib/payLink.js";
import { epcPayload, extractKid, formatNoAccount, kidCheck, noAccountFromIban, noAccountValid } from "../services/payHelpers.js";

/**
 * Pay a bill by hand: a QR code or copy-ready details to use in your own bank app. Nothing here contacts a bank or moves money,
 * so these routes do not need PAYMENTS_ENABLED. Each use is logged (status "shown") and turns "paid" when the bank sync sees the payment.
 */
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPEN_DAYS = 14;

type Input = { name: string; amount: number; currency: string; iban: string | null; reference: string | null };
function readInput(b: Record<string, unknown>): Input | string {
  const name = typeof b.name === "string" ? b.name.trim() : "";
  const currency = typeof b.currency === "string" ? b.currency.toUpperCase() : "";
  const a = b.amount;
  if (!name || name.length > 80) return "name is required (80 characters at most)";
  if (!/^[A-Z]{3}$/.test(currency)) return "currency must be 3 letters";
  if (typeof a !== "number" || !Number.isFinite(a) || a <= 0 || Math.abs(a * 100 - Math.round(a * 100)) > 1e-6) return "amount must be positive with at most 2 decimals";
  const reference = b.reference == null || b.reference === "" ? null : typeof b.reference === "string" && b.reference.length <= 140 ? b.reference.trim() : undefined;
  if (reference === undefined) return "reference must be text of at most 140 characters";
  const iban = b.iban == null || b.iban === "" ? null : normalizeIban(b.iban);
  if (b.iban && !iban) return "the IBAN does not look right (check digits fail)";
  return { name, amount: a, currency, iban, reference };
}

export async function payBillRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireUser);

  // What to show in the drawer. Writes nothing.
  app.post("/pay/bill-preview", async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const i = readInput(b);
    if (typeof i === "string") return reply.code(400).send({ error: i });
    const warnings: string[] = [];
    if (i.currency === "EUR") {
      const epc = i.iban ? epcPayload({ name: i.name, iban: i.iban, amount: i.amount, currency: "EUR", reference: i.reference }) : null;
      if (!i.iban) warnings.push(b.detected === true
        ? "Your bank sent no payee account for this payment. Card and direct-debit payments (Amazon, subscriptions) have none and are usually taken automatically, so there may be nothing to transfer. If you do pay this one by transfer, Edit the bill and add the payee's IBAN for a QR code."
        : "Add the payee's IBAN to this bill to get a QR code.");
      return { kind: "eur", amount: i.amount, currency: "EUR", payee: i.name, iban: i.iban, reference: i.reference, epc, warnings };
    }
    if (i.currency === "NOK") {
      const account = noAccountFromIban(i.iban);
      if (!account) warnings.push("Edit this bill and add the payee's account number to copy it from here.");
      else if (!noAccountValid(account)) warnings.push("The account number's check digit does not fit. Compare it with the bill.");
      const found = extractKid(i.reference), kid = found ? kidCheck(found) : null;
      if (kid && !kid.ok) warnings.push(kid.note);
      return { kind: "nok", amount: i.amount, currency: "NOK", payee: i.name, account: account ? formatNoAccount(account) : null, accountValid: account ? noAccountValid(account) : null,
        kid: kid ? { value: kid.normalized, ok: kid.ok, method: kid.method } : null, message: kid ? null : i.reference, epc: null, warnings };
    }
    warnings.push(`No QR code for ${i.currency}: copy the details into your bank app.`);
    return { kind: "other", amount: i.amount, currency: i.currency, payee: i.name, iban: i.iban, reference: i.reference, epc: null, warnings };
  });

  // Record that the details were shown or copied, or that a payment link was opened: that payment then awaits approval in the bank, and the
  // link is kept with it so it can be opened again.
  // Using the same bill and amount again within 14 days reuses the record, with the latest details.
  app.post("/pay/bill-orders", async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const i = readInput(b);
    if (typeof i === "string") return reply.code(400).send({ error: i });
    const method = b.method === "qr" || b.method === "copy" || b.method === "link" ? b.method : null;
    const billKey = typeof b.billKey === "string" && b.billKey.length > 0 && b.billKey.length <= 80 ? b.billKey : null;
    if (!method || !billKey) return reply.code(400).send({ error: "method (qr, copy or link) and billKey are required" });
    const link = method === "link" ? payLink(b.paymentLink) : null;
    if (method === "link" && !link) return reply.code(400).send({ error: "paymentLink must be an https link on tikkie.me, bunq.me or ideal.nl" });
    if (method === "qr" && !epcPayload({ name: i.name, iban: i.iban, amount: i.amount, currency: i.currency, reference: i.reference })) return reply.code(422).send({ error: "a QR code needs a EUR bill with a valid payee IBAN" });
    const open = (await pool.query(
      `SELECT id FROM payment_drafts WHERE user_id=$1 AND bill_key=$2 AND status IN ('shown','awaiting_approval') AND amount=$3 AND currency=$4 AND created_at > now() - make_interval(days => $5) LIMIT 1`,
      [req.userId, billKey, i.amount, i.currency, OPEN_DAYS])).rows[0];
    if (open) {
      await pool.query(`UPDATE payment_drafts SET payee_name=$3, payee_iban=$4, reference=$5, method=CASE WHEN method='link' THEN method ELSE $6 END,
           status=CASE WHEN $7::text IS NULL THEN status ELSE 'awaiting_approval' END, payment_link=COALESCE($7,payment_link) WHERE id=$1 AND user_id=$2 AND status IN ('shown','awaiting_approval')`,
        [open.id, req.userId, i.name, i.iban, i.reference, method, link?.url ?? null]);
      return { id: open.id, reused: true };
    }
    const r = await pool.query(
      `INSERT INTO payment_drafts(user_id,payee_id,amount,currency,reference,status,provider,expires_at,bill_key,method,payee_name,payee_iban,payment_link)
       VALUES ($1,NULL,$2,$3,$4,$10,'manual', now() + make_interval(days => $5),$6,$7,$8,$9,$11) RETURNING id`,
      [req.userId, i.amount, i.currency, i.reference, OPEN_DAYS, billKey, method, i.name, i.iban, link ? "awaiting_approval" : "shown", link?.url ?? null]);
    return reply.code(201).send({ id: r.rows[0].id, reused: false });
  });

  // "I paid it" without waiting for the bank sync, or "never mind".
  app.post("/pay/bill-orders/:id/paid", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!uuid.test(id)) return reply.code(404).send({ error: "not found" });
    const r = await pool.query("UPDATE payment_drafts SET status='paid', matched_at=now(), matched_by='manual' WHERE id=$1 AND user_id=$2 AND status IN ('shown','awaiting_approval') AND provider='manual'", [id, req.userId]);
    return r.rowCount ? { ok: true } : reply.code(404).send({ error: "not found or already closed" });
  });
  app.post("/pay/bill-orders/:id/cancel", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!uuid.test(id)) return reply.code(404).send({ error: "not found" });
    const r = await pool.query("UPDATE payment_drafts SET status='cancelled' WHERE id=$1 AND user_id=$2 AND status IN ('shown','awaiting_approval') AND provider='manual'", [id, req.userId]);
    return r.rowCount ? { ok: true } : reply.code(404).send({ error: "not found or already closed" });
  });

  // Open hand payments per bill, so the bills list can show "waiting for your bank".
  app.get("/pay/bill-orders/open", async (req) => {
    const rows = (await pool.query(
      `SELECT id, bill_key, amount::float AS amount, currency, method, status, payment_link, created_at FROM payment_drafts WHERE user_id=$1 AND status IN ('shown','awaiting_approval') ORDER BY created_at DESC`, [req.userId])).rows;
    return { currency: config.BASE_CURRENCY, orders: rows };
  });
}
