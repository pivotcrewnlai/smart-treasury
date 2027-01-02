// Checks markOwnTransfers and the spending totals against a real (local) Postgres. Needs a migrated DB + DATABASE_URL.
// Run: npm -w apps/api run e2e:transfers
import { pool } from "../src/db.js";
import { markOwnTransfers } from "../src/services/ownTransfers.js";
import { detectRecurring } from "../src/services/recurringEb.js";

let failed = 0;
const step = (n: string, ok: boolean, d = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${ok ? "" : "  " + d}`); if (!ok) failed++; };
const u = (await pool.query("INSERT INTO users(email) VALUES ($1) RETURNING id", [`tr+${Date.now()}@example.com`])).rows[0].id as string;
const item = (await pool.query(
  `INSERT INTO plaid_items(user_id,plaid_item_id,institution_name,access_token_enc) VALUES ($1,$2,'test','x') RETURNING id`, [u, `i${Date.now()}`]).catch(async () =>
  pool.query(`INSERT INTO plaid_items(user_id,plaid_item_id,institution_name) VALUES ($1,$2,'test') RETURNING id`, [u, `i${Date.now()}`]))).rows[0].id as string;
const acct = async (n: string, iban: string) => (await pool.query(
  `INSERT INTO accounts(item_id,user_id,plaid_account_id,name,type,iso_currency,iban) VALUES ($1,$2,$3,$4,'depository','EUR',$5) RETURNING id`, [item, u, `eb:t${n}${Date.now()}`, n, iban])).rows[0].id as string;
const [dnb, rev, bunq] = [await acct("dnb", "NO9386011117947"), await acct("rev", "LT121000011101001000"), await acct("bunq", "NL02BUNQ0123456789")];
const tx = async (acc: string, amt: number, daysAgo: number, extra: { payee?: string; debtor?: string; orig?: [number, string] } = {}) => (await pool.query(
  `INSERT INTO transactions(user_id,account_id,plaid_transaction_id,amount,iso_currency,posted_date,name,payee_iban,debtor_iban,original_amount,original_currency)
   VALUES ($1,$2,$3,$4,'EUR',current_date-$5::int,'x',$6,$7,$8,$9) RETURNING id`,
  [u, acc, `x${Math.random()}`, amt, daysAgo, extra.payee ?? null, extra.debtor ?? null, extra.orig?.[0] ?? null, extra.orig?.[1] ?? null])).rows[0].id as string;
const spend = async () => Number((await pool.query(
  `SELECT COALESCE(sum(amount),0) s FROM transactions WHERE user_id=$1 AND NOT is_transfer AND amount>0`, [u])).rows[0].s);

const a = await tx(dnb, 99.6, 3, { orig: [1150, "NOK"] }), b = await tx(rev, -100, 2);       // DNB (NOK) tops up Revolut, no IBAN given
const c = await tx(rev, 250, 5, { payee: "NL02BUNQ0123456789" }), d = await tx(bunq, -250, 5); // Revolut -> bunq, IBAN named on one side
const e = await tx(bunq, 42.5, 1);                                                                 // real spending
const f = await tx(dnb, 20, 1), g = await tx(rev, -20, 30);                                       // far apart: stays as is
const r1 = await markOwnTransfers(u);
const flag = async (id: string) => (await pool.query("SELECT is_transfer, transfer_source, category_primary FROM transactions WHERE id=$1", [id])).rows[0];
step("NOK -> EUR top-up is matched on both sides", (await flag(a)).is_transfer && (await flag(b)).is_transfer && (await flag(a)).transfer_source === "match");
step("IBAN of own account flags the outgoing side", (await flag(c)).transfer_source === "iban" && (await flag(c)).category_primary === "TRANSFER_OUT");
step("its incoming side is matched too", (await flag(d)).is_transfer === true && (await flag(d)).category_primary === "TRANSFER_IN");
step("real spending is untouched", (await flag(e)).is_transfer === false);
step("unrelated far-apart rows are untouched", !(await flag(f)).is_transfer && !(await flag(g)).is_transfer);
step("spending total is only real spending (42.50 + 20.00)", Math.abs((await spend()) - 62.5) < 1e-6, String(await spend()));
// One-sided moves named after another connected bank (no IBAN, no partner booking).
const item2 = (await pool.query(`INSERT INTO plaid_items(user_id,plaid_item_id,institution_name,access_token_enc) VALUES ($1,$2,'Revolut Bank UAB','x') RETURNING id`, [u, `j${Date.now()}`])).rows[0].id as string;
const acct2 = (await pool.query(`INSERT INTO accounts(item_id,user_id,plaid_account_id,name,type,iso_currency) VALUES ($1,$2,$3,'rev2','depository','EUR') RETURNING id`, [item2, u, `r2${Date.now()}`])).rows[0].id as string;
const named = async (acc: string, amt: number, name: string, daysAgo = 40) => (await pool.query(
  `INSERT INTO transactions(user_id,account_id,plaid_transaction_id,amount,iso_currency,posted_date,name) VALUES ($1,$2,$3,$4,'EUR',current_date-$6::int,$5) RETURNING id`, [u, acc, `n${Math.random()}`, amt, name, daysAgo])).rows[0].id as string;
const h = await named(bunq, -300, "Revolut Bank UAB"), i = await named(bunq, 9.99, "Revolut plan fee"), j = await named(acct2, -15, "Revolut Bank UAB"), k = await named(bunq, -500, "Acme BV salaris"), m = await named(bunq, 13.99, "Revolut Pro");
const exOut = await named(bunq, 100, "Exchanged to NOK"), exIn = await named(bunq, -100, "Exchanged to EUR");
const spare = await named(bunq, 0.42, "Revpoints Spare Change"), correction = await named(bunq, -40, "Kontoregulering, Mobil Overføring");
await markOwnTransfers(u);
step("credit from another connected bank is a transfer", (await flag(h)).is_transfer === true);
step("a fee paid to that bank is still spending", (await flag(i)).is_transfer === false);
step("a row inside that same bank is not flagged by its own name", (await flag(j)).is_transfer === false);
step("a plan name ending in a word boundary is still spending", (await flag(m)).is_transfer === false);
step("a real payer is untouched", (await flag(k)).is_transfer === false);
step("both sides of a same-account currency exchange are excluded", (await flag(exOut)).is_transfer === true && (await flag(exIn)).is_transfer === true);
step("spare-change savings are excluded", (await flag(spare)).is_transfer === true && (await flag(spare)).category_primary === "TRANSFER_OUT");
step("a bank correction is excluded from income", (await flag(correction)).is_transfer === true && (await flag(correction)).category_primary === "TRANSFER_IN");
for (const ago of [30, 60, 90]) { await named(bunq, 75, "Exchanged to EUR", ago); await named(bunq, -75, "Exchanged to NOK", ago); await named(bunq, 12, "Real subscription", ago); }
const stream = async (description: string) => (await pool.query("SELECT is_active FROM recurring_streams WHERE user_id=$1 AND description=$2", [u, description])).rows[0];
await detectRecurring(u);
step("recurring history is detected before reclassification", (await stream("Exchanged to EUR"))?.is_active === true && (await stream("Exchanged to NOK"))?.is_active === true && (await stream("Real subscription"))?.is_active === true);
await markOwnTransfers(u);
await detectRecurring(u);
step("recurring transfers are retired from bills and income inputs", (await stream("Exchanged to EUR"))?.is_active === false && (await stream("Exchanged to NOK"))?.is_active === false);
step("a recurring real payment stays active", (await stream("Real subscription"))?.is_active === true);
const r2 = await markOwnTransfers(u);
step("second run changes nothing", r2.byIban === 0 && r2.byText === 0 && r2.byMatch === 0 && r2.byName === 0, JSON.stringify({ r1, r2 }));
await pool.query("DELETE FROM users WHERE id=$1", [u]);
await pool.end();
if (failed) { console.error(`${failed} failed`); process.exit(1); }
