import type { PoolClient } from "pg";
import { pool, tx } from "../db.js";
import { decrypt } from "../lib/crypto.js";
import { plaid, plaidErrorCode } from "../lib/plaid.js";
import { audit } from "../lib/audit.js";
import { refreshRecurring } from "./recurring.js";
import { evaluateAlerts } from "./alerts.js";
import { syncEbItem } from "./syncEb.js";
import { detectRecurring } from "./recurringEb.js";
import { EbError, type PsuHeaders } from "../lib/enablebanking.js";

type Item = { id: string; user_id: string; plaid_item_id: string; access_token_enc: string; tx_cursor: string | null; provider: string };

/** Fully sync one item: accounts/balances, then transactions via cursor, then derived data. Safe to call repeatedly. */
export async function syncItem(itemId: string, opts: { psu?: PsuHeaders } = {}): Promise<void> {
  const { rows } = await pool.query<Item>(
    "SELECT id,user_id,plaid_item_id,access_token_enc,tx_cursor,provider FROM plaid_items WHERE id=$1 AND status<>'revoked'", [itemId]);
  const item = rows[0];
  if (!item) return;
  const accessToken = decrypt(item.access_token_enc, item.plaid_item_id);
  if (item.provider === "enable_banking") return syncEb(item, accessToken, opts.psu);
  try {
    await syncAccounts(item, accessToken);
    await syncTransactions(item, accessToken);
    await pool.query("UPDATE plaid_items SET status='healthy', last_error_code=NULL, last_synced_at=now() WHERE id=$1", [item.id]);
    await refreshRecurring(item.user_id, accessToken).catch(() => { /* recurring needs history; non-fatal */ });
    await evaluateAlerts(item.user_id);
  } catch (e) {
    const code = plaidErrorCode(e);
    // User must re-authenticate (MFA change, password change, consent expired): flag + alert, do not retry blindly.
    if (code === "ITEM_LOGIN_REQUIRED") {
      await pool.query("UPDATE plaid_items SET status='needs_reauth', last_error_code=$2 WHERE id=$1", [item.id, code]);
      await pool.query(
        `INSERT INTO alerts(user_id,type,severity,title,body,dedupe_key)
         VALUES ($1,'reauth_needed','warning','Reconnect your bank','Your bank needs you to sign in again (MFA or password change).',$2)
         ON CONFLICT (user_id,dedupe_key) DO NOTHING`, [item.user_id, `reauth:${item.id}`]);
      await audit({ userId: item.user_id, actor: "system", action: "item.needs_reauth", target: item.id });
      return;
    }
    await pool.query("UPDATE plaid_items SET status='error', last_error_code=$2 WHERE id=$1", [item.id, code ?? "UNKNOWN"]);
    throw e;
  }
}

async function syncAccounts(item: Item, accessToken: string) {
  // /accounts/balance/get returns real-time balances (billed per call); use /accounts/get if cached is fine.
  const { data } = await plaid.accountsGet({ access_token: accessToken });
  await tx(async (c) => {
    for (const a of data.accounts) {
      const res = await c.query(
        `INSERT INTO accounts(item_id,user_id,plaid_account_id,name,mask,type,subtype,iso_currency,current_balance,available_balance,credit_limit,updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now())
         ON CONFLICT (plaid_account_id) DO UPDATE SET name=EXCLUDED.name, current_balance=EXCLUDED.current_balance,
           available_balance=EXCLUDED.available_balance, credit_limit=EXCLUDED.credit_limit, updated_at=now()
         RETURNING id`,
        [item.id, item.user_id, a.account_id, a.name, a.mask, a.type, a.subtype,
         a.balances.iso_currency_code ?? "USD", a.balances.current, a.balances.available, a.balances.limit]);
      await c.query(
        `INSERT INTO balance_snapshots(account_id,as_of,current_balance,available_balance) VALUES ($1,current_date,$2,$3)
         ON CONFLICT (account_id,as_of) DO UPDATE SET current_balance=EXCLUDED.current_balance, available_balance=EXCLUDED.available_balance`,
        [res.rows[0].id, a.balances.current, a.balances.available]);
    }
  });
}

async function syncTransactions(item: Item, accessToken: string) {
  let cursor = item.tx_cursor ?? undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      let hasMore = true;
      while (hasMore) {
        const { data } = await plaid.transactionsSync({ access_token: accessToken, cursor, count: 500 });
        // Persist page + cursor atomically so a crash never skips or double-applies data.
        await tx(async (c) => {
          const acct = await accountIdMap(c, item.id);
          for (const t of [...data.added, ...data.modified]) {
            const accountId = acct.get(t.account_id);
            if (!accountId) continue;
            await c.query(
              `INSERT INTO transactions(user_id,account_id,plaid_transaction_id,amount,iso_currency,posted_date,authorized_date,
                 merchant_name,name,category_primary,category_detailed,pending,is_transfer)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
               ON CONFLICT (plaid_transaction_id) DO UPDATE SET amount=EXCLUDED.amount, posted_date=EXCLUDED.posted_date,
                 merchant_name=EXCLUDED.merchant_name, name=EXCLUDED.name, category_primary=EXCLUDED.category_primary,
                 category_detailed=EXCLUDED.category_detailed, pending=EXCLUDED.pending, removed_at=NULL`,
              [item.user_id, accountId, t.transaction_id, t.amount, t.iso_currency_code ?? "USD", t.date, t.authorized_date,
               t.merchant_name, t.name, t.personal_finance_category?.primary, t.personal_finance_category?.detailed, t.pending,
               (t.personal_finance_category?.primary ?? "").startsWith("TRANSFER")]);
          }
          for (const r of data.removed) {
            await c.query("UPDATE transactions SET removed_at=now() WHERE plaid_transaction_id=$1", [r.transaction_id]);
          }
          await c.query("UPDATE plaid_items SET tx_cursor=$2 WHERE id=$1", [item.id, data.next_cursor]);
        });
        cursor = data.next_cursor;
        hasMore = data.has_more;
      }
      return;
    } catch (e) {
      // Data changed mid-pagination: restart this pull from the last persisted cursor.
      if (plaidErrorCode(e) === "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION") {
        const r = await pool.query("SELECT tx_cursor FROM plaid_items WHERE id=$1", [item.id]);
        cursor = r.rows[0]?.tx_cursor ?? undefined;
        continue;
      }
      throw e;
    }
  }
}

async function accountIdMap(c: PoolClient, itemId: string) {
  const r = await c.query("SELECT id, plaid_account_id FROM accounts WHERE item_id=$1", [itemId]);
  return new Map<string, string>(r.rows.map((x) => [x.plaid_account_id, x.id]));
}

/** Enable Banking path. Consent lapses after ~180 days (PSD2): flag for re-authorisation instead of retrying. */
async function syncEb(item: Item, sessionId: string, psu?: PsuHeaders) {
  try {
    await syncEbItem(item, sessionId, psu);
    await pool.query("UPDATE plaid_items SET status='healthy', last_error_code=NULL, rate_limited_until=NULL, last_synced_at=now() WHERE id=$1", [item.id]);
    await detectRecurring(item.user_id).catch(() => { /* needs history; non-fatal */ });
    await evaluateAlerts(item.user_id);
  } catch (e) {
    const code = e instanceof EbError ? e.code : undefined;
    if (code && ["EXPIRED_SESSION", "CLOSED_SESSION", "REVOKED_SESSION", "SESSION_DOES_NOT_EXIST", "ASPSP_PSU_ACTION_REQUIRED"].includes(code)) {
      await pool.query("UPDATE plaid_items SET status='needs_reauth', last_error_code=$2 WHERE id=$1", [item.id, code]);
      await pool.query(
        `INSERT INTO alerts(user_id,type,severity,title,body,dedupe_key)
         VALUES ($1,'reauth_needed','warning','Reconnect your bank','Your bank connection has expired (banks require re-approval about every 180 days).',$2)
         ON CONFLICT (user_id,dedupe_key) DO NOTHING`, [item.user_id, `reauth:${item.id}`]);
      await audit({ userId: item.user_id, actor: "system", action: "item.needs_reauth", target: item.id });
      return;
    }
    // Bank fetch limit reached (many banks allow ~4 unattended fetches a day): stop fetching for 6 hours, as Enable Banking advises.
    if (code === "ASPSP_RATE_LIMIT_EXCEEDED") {
      await pool.query("UPDATE plaid_items SET last_error_code=$2, rate_limited_until=now()+interval '6 hours' WHERE id=$1", [item.id, code]);
      throw e;
    }
    await pool.query("UPDATE plaid_items SET status='error', last_error_code=$2 WHERE id=$1", [item.id, code ?? "UNKNOWN"]);
    throw e;
  }
}
