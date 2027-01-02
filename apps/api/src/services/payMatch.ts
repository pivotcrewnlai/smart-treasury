import { pool } from "../db.js";
import { config } from "../config.js";
import { findMatch, type OpenOrder, type SeenTxn } from "./payHelpers.js";

/**
 * After a bank sync: close hand-payment records that the bank now shows as paid, and expire old ones.
 * Never throws: a problem here must not make the sync itself fail.
 */
export async function matchShownOrders(userId: string): Promise<{ matched: number; expired: number }> {
  try {
    const expired = (await pool.query("UPDATE payment_drafts SET status='expired' WHERE user_id=$1 AND status IN ('shown','awaiting_approval') AND provider='manual' AND expires_at < now()", [userId])).rowCount ?? 0;
    const orders = (await pool.query(
      `SELECT id, amount::float AS amount, currency, payee_iban, payee_name, reference, method, created_at FROM payment_drafts
       WHERE user_id=$1 AND status IN ('shown','awaiting_approval') AND provider='manual' ORDER BY created_at`, [userId])).rows;
    if (!orders.length) return { matched: 0, expired };
    const since = new Date(orders[0].created_at.getTime() - 3 * 864e5).toISOString().slice(0, 10);
    const taken = new Set<string>((await pool.query("SELECT matched_txn_id FROM payment_drafts WHERE user_id=$1 AND matched_txn_id IS NOT NULL", [userId])).rows.map((r) => r.matched_txn_id));
    const txns: SeenTxn[] = (await pool.query(
      `SELECT id, to_char(posted_date,'YYYY-MM-DD') AS date, amount::float AS amount, original_amount::float AS oa, original_currency, payee_iban, payee_reference, name, bank_code, is_transfer
       FROM transactions WHERE user_id=$1 AND posted_date >= $2 AND amount > 0 AND pending=false AND removed_at IS NULL`, [userId, since]))
      .rows.filter((r) => !taken.has(r.id)).map((r) => ({ id: r.id, date: r.date, amount: r.amount, baseCurrency: config.BASE_CURRENCY, originalAmount: r.oa, originalCurrency: r.original_currency,
        payeeIban: r.payee_iban, payeeReference: r.payee_reference, name: r.name, bankCode: r.bank_code, isTransfer: r.is_transfer }));
    let matched = 0;
    for (const o of orders) {
      const order: OpenOrder = { id: o.id, amount: o.amount, currency: o.currency, payeeIban: o.payee_iban, payeeName: o.payee_name, reference: o.reference, createdAt: o.created_at, method: o.method };
      const m = findMatch(order, txns.filter((t) => !taken.has(t.id)));
      if (!m) continue;
      taken.add(m.txn.id);
      await pool.query("UPDATE payment_drafts SET status='paid', matched_txn_id=$2, matched_at=now(), matched_by=$3 WHERE id=$1 AND status IN ('shown','awaiting_approval')", [o.id, m.txn.id, m.by]);
      matched++;
    }
    return { matched, expired };
  } catch (e) {
    console.error("payment matching failed (ignored):", (e as Error).message);
    return { matched: 0, expired: 0 };
  }
}
