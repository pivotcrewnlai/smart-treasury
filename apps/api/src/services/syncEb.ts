import { createHash } from "node:crypto";
import { pool, tx } from "../db.js";
import * as eb from "../lib/enablebanking.js";
import { categorize } from "./categorize.js";
import { classifyPayKind, type PayKind } from "../lib/payKind.js";
import { ibanFromNoAccount } from "./payHelpers.js";
import { matchShownOrders } from "./payMatch.js";
import { markOwnTransfers } from "./ownTransfers.js";
import { normalize, normalizeBacklog, type BankRate, type Normalized } from "../lib/fx.js";

type Item = { id: string; user_id: string; tx_cursor: string | null };

const num = (s?: string) => (s === undefined ? null : Number(s));
const CURRENT = ["CLBD", "ITBD", "XPCD", "OPBD"]; // booked balances
const AVAILABLE = ["CLAV", "ITAV", "FWAV", "OPAV"]; // available balances

/** Sync accounts, balances and transactions of one Enable Banking session. Throws EbError on bank/session problems. */
export async function syncEbItem(item: Item, sessionId: string, psu?: eb.PsuHeaders) {
  const session = await eb.getSession(sessionId);
  if (session.status && session.status !== "AUTHORIZED") throw new eb.EbError(403, "REVOKED_SESSION", `session ${session.status}`);
  const today = new Date().toISOString().slice(0, 10);
  // Re-read a week before the last sync: banks book late and amend recent entries (upsert makes this idempotent).
  const from = item.tx_cursor ? new Date(Date.parse(item.tx_cursor) - 7 * 864e5).toISOString().slice(0, 10) : undefined;

  const accountsData = session.accounts_data ?? [];
  if (!accountsData.length) throw new eb.EbError(502, "NO_ACCOUNTS_IN_SESSION", "session has no accounts");
  let okAccounts = 0, lastErr: unknown;
  for (const acct of accountsData) {
    try {
      await syncEbAccount(item, acct, from, today, psu);
      okAccounts++;
    } catch (e) {
      // One misbehaving account (e.g. a bank sub-account without balances) must not block the others.
      lastErr = e;
      if (e instanceof eb.EbError && ["EXPIRED_SESSION", "CLOSED_SESSION", "REVOKED_SESSION", "SESSION_DOES_NOT_EXIST"].includes(e.code ?? "")) throw e;
    }
  }
  if (!okAccounts) throw lastErr;
  await normalizeBacklog(item.user_id); // convert leftovers (older rows, rates that were unavailable earlier)
  await pool.query("UPDATE plaid_items SET tx_cursor=$2 WHERE id=$1", [item.id, today]);
  await markOwnTransfers(item.user_id); // moves between the user's own accounts are not spending or income
  await matchShownOrders(item.user_id); // close hand-payment records the bank now shows as paid
}

async function syncEbAccount(item: Item, acct: eb.EbSessionAccount, from: string | undefined, today: string, psu?: eb.PsuHeaders) {
  {
    // Every call to the bank counts against its fetch limits: fetch account details only the first time.
    const known = (await pool.query("SELECT name, mask, type, subtype, iban FROM accounts WHERE plaid_account_id=$1", [`eb:${acct.identification_hash}`])).rows[0];
    let detailsFailed = false; // a failed lookup must not store '' (= "bank gave none"), or the IBAN would never be retried
    const details = known && known.iban !== null ? ({} as Partial<eb.EbAccount>) : await eb.getDetails(acct.uid, psu).catch(() => { detailsFailed = true; return {} as Partial<eb.EbAccount>; });
    const balances = await eb.getBalances(acct.uid, psu);
    const pick = (types: string[]) => balances.find((b) => types.includes(b.balance_type));
    const current = num((pick(CURRENT) ?? balances[0])?.balance_amount.amount);
    const available = num((pick(AVAILABLE) ?? pick(CURRENT) ?? balances[0])?.balance_amount.amount);
    const currency = (pick(CURRENT) ?? balances[0])?.balance_amount.currency ?? details.currency ?? "EUR";
    const iban = details.account_id?.iban;
    const kind = details.cash_account_type;
    const name = known?.name ?? details.name ?? details.product ?? iban ?? "Account";

    // identification_hash is stable across re-authorisations, so relinking keeps history.
    const externalId = `eb:${acct.identification_hash}`;
    const accountId = await tx(async (c) => {
      const r = await c.query(
        `INSERT INTO accounts(item_id,user_id,plaid_account_id,name,mask,type,subtype,iso_currency,current_balance,available_balance,credit_limit,iban,updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,now())
         ON CONFLICT (plaid_account_id) DO UPDATE SET item_id=EXCLUDED.item_id, name=EXCLUDED.name, iban=COALESCE(accounts.iban, EXCLUDED.iban), iso_currency=EXCLUDED.iso_currency,
           current_balance=EXCLUDED.current_balance, available_balance=EXCLUDED.available_balance, updated_at=now()
         RETURNING id`,
        [item.id, item.user_id, externalId, name, known?.mask ?? iban?.slice(-4) ?? null, known?.type ?? (kind === "CARD" ? "credit" : "depository"),
         known?.subtype ?? (kind === "SVGS" ? "savings" : kind === "CARD" ? "credit card" : "checking"), currency, current, available,
         num(details.credit_limit?.amount), detailsFailed ? null : (iban ?? "").replace(/\s/g, "").toUpperCase()]);
      await c.query(
        `INSERT INTO balance_snapshots(account_id,as_of,current_balance,available_balance) VALUES ($1,current_date,$2,$3)
         ON CONFLICT (account_id,as_of) DO UPDATE SET current_balance=EXCLUDED.current_balance, available_balance=EXCLUDED.available_balance`,
        [r.rows[0].id, current, available]);
      return r.rows[0].id as string;
    });

    const txns = await eb.getTransactions(acct.uid, from, psu);
    // Convert first (this may call the rate service), then write in one short transaction.
    const prepared: { t: eb.EbTransaction; counterparty: string | null; label: string; date: string; cat: ReturnType<typeof categorize>; ref: string; fx: Normalized; iban: string | null; debtorIban: string | null; payRef: string | null; kind: PayKind | null; bankCode: string | null }[] = [];
    for (const t of txns) {
      if (t.status !== "BOOK") continue;
      const credit = t.credit_debit_indicator === "CRDT";
      const counterparty = (credit ? t.debtor?.name : t.creditor?.name) ?? null;
      const remittance = (t.remittance_information ?? []).join(" ").trim();
      const label = counterparty ?? (remittance.slice(0, 80) || t.bank_transaction_code?.description || "Transaction");
      // Booking date is when the money settled, so it selects the exchange rate too.
      const date = t.booking_date ?? t.value_date ?? t.transaction_date ?? today;
      const cat = categorize(`${counterparty ?? ""} ${remittance} ${t.note ?? ""}`, credit);
      // Banks differ in which id they supply; fall back to a hash of the entry so re-reads stay idempotent.
      const ref = t.entry_reference || t.transaction_id ||
        createHash("sha256").update([date, t.transaction_amount.amount, t.credit_debit_indicator, label, remittance].join("|")).digest("hex").slice(0, 24);
      const signed = `${credit ? "-" : ""}${t.transaction_amount.amount.replace(/^[-+]/, "")}`; // app convention: positive = money out
      const fx = await normalize(signed, t.transaction_amount.currency, date, t.exchange_rate as BankRate | undefined);
      // Where the money went (outgoing only), so a bill can be paid by hand with the right details.
      const iban = credit ? null : (t.creditor_account?.iban ?? "").replace(/\s/g, "").toUpperCase().slice(0, 34)
        || (t.transaction_amount.currency === "NOK" ? ibanFromNoAccount(t.creditor_account?.other?.identification) : null) || null; // Norwegian banks may send only the 11-digit account
      const debtorIban = credit ? (t.debtor_account?.iban ?? "").replace(/\s/g, "").toUpperCase().slice(0, 34) || null : null;
      const payRef = credit ? null : (t.reference_number || remittance).slice(0, 140) || null;
      const btc = t.bank_transaction_code;
      const kind = credit ? null : classifyPayKind({ description: btc?.description, code: btc?.code, subCode: btc?.sub_code, mcc: t.merchant_category_code, currency: t.transaction_amount.currency,
        text: `${counterparty ?? ""} ${remittance}` });
      const bankCode = [btc?.description, btc?.code, btc?.sub_code].filter(Boolean).join(" · ").slice(0, 120) || null;
      prepared.push({ t, counterparty, label, date, cat, ref, fx, iban, debtorIban, payRef, kind, bankCode });
    }
    await tx(async (c) => {
      for (const { t, counterparty, label, date, cat, ref, fx, iban, debtorIban, payRef, kind, bankCode } of prepared) {
        await c.query(
          `INSERT INTO transactions(user_id,account_id,plaid_transaction_id,amount,iso_currency,posted_date,authorized_date,
             merchant_name,name,category_primary,pending,is_transfer,original_amount,original_currency,fx_rate,fx_source,payee_iban,payee_reference,pay_kind,bank_code,debtor_iban)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,false,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
           ON CONFLICT (plaid_transaction_id) DO UPDATE SET amount=EXCLUDED.amount, iso_currency=EXCLUDED.iso_currency, posted_date=EXCLUDED.posted_date,
             merchant_name=EXCLUDED.merchant_name, name=EXCLUDED.name, removed_at=NULL,
             category_primary=CASE WHEN EXCLUDED.is_transfer THEN EXCLUDED.category_primary ELSE transactions.category_primary END,
             is_transfer=transactions.is_transfer OR EXCLUDED.is_transfer,
             original_amount=EXCLUDED.original_amount, original_currency=EXCLUDED.original_currency, fx_rate=EXCLUDED.fx_rate, fx_source=EXCLUDED.fx_source,
             payee_iban=COALESCE(EXCLUDED.payee_iban, transactions.payee_iban), payee_reference=COALESCE(EXCLUDED.payee_reference, transactions.payee_reference),
             pay_kind=COALESCE(EXCLUDED.pay_kind, transactions.pay_kind), bank_code=COALESCE(EXCLUDED.bank_code, transactions.bank_code), debtor_iban=COALESCE(EXCLUDED.debtor_iban, transactions.debtor_iban)
           -- a re-read during an FX outage must not overwrite a row that is already converted
           WHERE EXCLUDED.fx_source <> 'pending' OR transactions.fx_source IS NULL OR transactions.fx_source = 'pending'`,
          [item.user_id, accountId, `eb:${acct.identification_hash}:${ref}`, fx.amount, fx.currency, date,
           t.transaction_date ?? null, counterparty, label, cat.primary, cat.transfer, fx.original_amount, fx.original_currency, fx.fx_rate, fx.fx_source, iban, payRef, kind, bankCode, debtorIban]);
      }
    });
  }
}
