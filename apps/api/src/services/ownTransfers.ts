import { randomUUID } from "node:crypto";
import { pool, tx } from "../db.js";
import { TRANSFER_PG } from "./categorize.js";
import { pairTransfers, brandOf, BANK_COSTS_PG, type PairTxn } from "./transferPairs.js";

/**
 * Marks moves between the user's own accounts as transfers, so they are not counted as spending or income.
 * 1) the bank names one of the user's own IBANs as payee/payer; 2) the description identifies an internal move;
 * 3) an outgoing and an incoming booking in two of their accounts match on amount (after currency conversion)
 * within a few days, which also catches card-style top-ups that carry no IBAN; 4) the text names another connected bank.
 * Safe to run any number of times.
 */
export async function markOwnTransfers(userId: string): Promise<{ byIban: number; byText: number; byMatch: number; byName: number }> {
  const byIban = await pool.query(
    `UPDATE transactions t SET is_transfer=true, transfer_source='iban',
       category_primary=CASE WHEN t.amount>0 THEN 'TRANSFER_OUT' ELSE 'TRANSFER_IN' END
     WHERE t.user_id=$1 AND t.removed_at IS NULL AND t.transfer_source IS NULL
       AND COALESCE(CASE WHEN t.amount>0 THEN t.payee_iban ELSE t.debtor_iban END,'') <> ''
       AND COALESCE(CASE WHEN t.amount>0 THEN t.payee_iban ELSE t.debtor_iban END,'') IN
           (SELECT upper(replace(a.iban,' ','')) FROM accounts a WHERE a.user_id=$1 AND COALESCE(a.iban,'') <> '' AND a.id <> t.account_id)`, [userId]);

  const byText = await pool.query(
    `UPDATE transactions t SET is_transfer=true, transfer_source='match',
       category_primary=CASE WHEN t.amount>0 THEN 'TRANSFER_OUT' ELSE 'TRANSFER_IN' END
     WHERE t.user_id=$1 AND t.removed_at IS NULL AND t.transfer_source IS NULL AND NOT t.is_transfer
       AND lower(COALESCE(t.merchant_name,'') || ' ' || t.name) ~ $2`, [userId, TRANSFER_PG]);

  const rows = (await pool.query(
    `SELECT id, account_id, amount::float AS amount, to_char(posted_date,'YYYY-MM-DD') AS date, iso_currency,
            original_amount::float AS original_amount, original_currency
     FROM transactions WHERE user_id=$1 AND removed_at IS NULL AND NOT pending AND transfer_pair_id IS NULL AND posted_date >= current_date-400`, [userId])).rows;
  const pairs = pairTransfers(rows.map((r): PairTxn => ({ id: r.id, accountId: r.account_id, amount: r.amount, date: r.date, currency: r.iso_currency,
    originalAmount: r.original_amount, originalCurrency: r.original_currency })));
  await tx(async (c) => {
    for (const [o, i] of pairs) {
      const pid = randomUUID();
      await c.query(
        `UPDATE transactions SET is_transfer=true, transfer_source=COALESCE(transfer_source,'match'), transfer_pair_id=$3,
           category_primary=CASE WHEN amount>0 THEN 'TRANSFER_OUT' ELSE 'TRANSFER_IN' END WHERE id IN ($1,$2)`, [o, i, pid]);
    }
  });

  // One-sided moves (no IBAN, no partner booking): the bank text names another bank the user has connected,
  // e.g. a credit "Revolut Bank UAB" into bunq. Fees and plans paid to that bank are real spending and stay.
  const banks = (await pool.query(`SELECT id, institution_name FROM plaid_items WHERE user_id=$1`, [userId])).rows
    .map((r: { id: string; institution_name: string | null }) => ({ id: r.id, brand: brandOf(r.institution_name) })).filter((b) => b.brand);
  let byName = 0;
  for (const b of banks) {
    const r = await pool.query(
      `UPDATE transactions t SET is_transfer=true, transfer_source='match',
         category_primary=CASE WHEN t.amount>0 THEN 'TRANSFER_OUT' ELSE 'TRANSFER_IN' END
       FROM accounts a
       WHERE a.id=t.account_id AND a.item_id <> $2 AND t.user_id=$1 AND t.removed_at IS NULL AND NOT t.pending
         AND t.transfer_source IS NULL AND t.transfer_pair_id IS NULL AND NOT t.is_transfer
         AND lower(COALESCE(t.merchant_name,'') || ' ' || t.name) ~ ('\\y' || $3 || '\\y')
         AND (t.amount<0 OR lower(COALESCE(t.merchant_name,'') || ' ' || t.name) !~ $4)`, [userId, b.id, b.brand, BANK_COSTS_PG]);
    byName += r.rowCount ?? 0;
  }
  return { byIban: byIban.rowCount ?? 0, byText: byText.rowCount ?? 0, byMatch: pairs.length * 2, byName };
}
