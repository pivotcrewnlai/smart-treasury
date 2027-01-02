import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";
import { kidHint } from "../../api/src/lib/kid";
import { payLink } from "../../api/src/lib/payLink";
import { moneyIn, shortDate } from "./format";
import { latestOnly } from "./metrics";
import { Section } from "./Section";
import { PayDrawer } from "./PayDrawer";
import { Chips, EmptyState, ErrorCard, LoadingCard, sortBy, useSort } from "./ui";

type Bill = { id: string; source: "detected" | "manual"; name: string; amount: number; currency: string; amountBase: number | null; frequency: string; nextDate: string;
  isSubscription: boolean; hidden: boolean; edited: boolean; overdue: boolean;
  priceChange: { from: number; to: number } | null; yearlyCost: number; variableAmount: boolean; occurrences30: number;
  lastPaid: string | null; payeeIban: string | null; payeeReference: string | null; automatic: boolean; automaticWhy: string | null; payKind: string | null; paidRecently: boolean; looksAutomatic: boolean };
type Waiting = { bill_key: string; status: "shown" | "awaiting_approval"; payment_link: string | null };
type BSort = "date" | "amount" | "name";
type BFilter = "all" | "overdue" | "subs" | "changes";
type Totals = { total: number; skipped: number; open: number; paidAgain: number; automatic: number };
type Data = { currency: string; days: number; bills: Bill[]; automatic: Bill[]; paid: Bill[]; hidden: Bill[]; totals: { next7: Totals; next30: Totals } };

const FREQ: Record<string, string> = { WEEKLY: "weekly", BIWEEKLY: "every 2 weeks", SEMI_MONTHLY: "twice a month", MONTHLY: "monthly", ANNUALLY: "yearly" };
/** Search, filters and sorting only help once the list is longer than a glance. */
const TOOLS_FROM = 8;
const enc = encodeURIComponent;
const WHY: Record<string, string> = { you: "marked by you", card: "card payment", direct_debit: "direct debit", avtalegiro: "AvtaleGiro", standing_order: "standing order", transfer: "transfer" };
const wentUp = (b: Bill) => !!b.priceChange && b.priceChange.to > b.priceChange.from;
const PriceUp = ({ b }: { b: Bill }) => (wentUp(b) ? <span className="chip bad">price up to {moneyIn(b.priceChange!.to, b.currency)}</span> : null);
const daysAgo = (d: string) => Math.round((Date.now() - Date.parse(`${d}T00:00:00Z`)) / 864e5);
/** Copy what is needed to pay by hand in the bank app. Nothing is sent anywhere. */
const copyDetails = (b: Bill) => {
  const text = [b.name, b.payeeIban && `IBAN: ${b.payeeIban}`, `Amount: ${b.amount.toFixed(2)} ${b.currency}`, b.payeeReference && `Reference: ${b.payeeReference}`].filter(Boolean).join("\n");
  return navigator.clipboard.writeText(text);
};

/** Upcoming bills: guesses from your history with your fixes on top. Edits are stored separately, so syncs never undo them. */
export function Bills({ reloadKey, onChange }: { reloadKey: number; onChange?: () => void }) {
  const [days, setDays] = useState(30);
  const [data, setData] = useState<Data | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [edit, setEdit] = useState<string | null>(null); // bill id being edited, or "new"
  const [copied, setCopied] = useState<string | null>(null);
  const [more, setMore] = useState<string | null>(null); // bill id whose details are open
  const [paying, setPaying] = useState<Bill | null>(null); // bill shown in the pay drawer
  const [waiting, setWaiting] = useState<Map<string, Waiting>>(new Map()); // bills with a hand payment waiting for the bank
  const loadWaiting = useCallback(() => { api<{ orders: Waiting[] }>("/pay/bill-orders/open").then((r) => setWaiting(new Map([...r.orders].reverse().map((o) => [o.bill_key, o])))).catch(() => undefined); }, []);
  useEffect(loadWaiting, [loadWaiting, reloadKey]);
  const latest = useRef(latestOnly()).current;
  const load = useCallback(() => { latest(api<Data>(`/bills?days=${days}`), (d) => { setData(d); setErr(null); }, (e) => setErr(String(e.message ?? e))); }, [days, latest]);
  useEffect(load, [load, reloadKey]);

  const [filter, setFilter] = useState<BFilter>("all");
  const [q, setQ] = useState("");
  const sort = useSort<BSort>("date", "asc");
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = (data?.bills ?? []).filter((b) => (filter === "all" || (filter === "overdue" ? b.overdue : filter === "subs" ? b.isSubscription : !!b.priceChange)) && (!needle || b.name.toLowerCase().includes(needle)));
    return sortBy(list, sort.key, sort.dir, { date: (b) => b.nextDate, amount: (b) => b.amountBase ?? b.amount, name: (b) => b.name.toLowerCase() });
  }, [data, filter, q, sort.key, sort.dir]);

  const run = async (p: Promise<unknown>) => { try { await p; setEdit(null); load(); onChange?.(); } catch (e) { setErr(String((e as Error).message ?? e)); } };
  const patch = (id: string, body: object) => run(api(`/bills/${enc(id)}`, { method: "PATCH", body: JSON.stringify(body) }));

  /** For bills that follow use, such as energy and water: no price alerts. */
  const varies = (b: Bill) => <button className={`seg ${b.variableAmount ? "on" : ""}`} aria-pressed={b.variableAmount} aria-label={`Amount varies: ${b.name}`}
    title="For bills that depend on use, such as energy or water: a higher amount is not reported as a price increase" onClick={() => patch(b.id, { variableAmount: !b.variableAmount })}>Amount varies</button>;

  if (!data) return err ? <ErrorCard id="bills" title="Upcoming bills" message={err} /> : <LoadingCard id="bills" label="Loading bills" height={300} />;
  const cur = data.currency;
  const { next7, next30 } = data.totals, skipped = next30.skipped;
  const overdue = data.bills.filter((x) => x.overdue).length;
  const unseen = overdue + data.automatic.filter((x) => x.overdue).length; // an automatic payment that did not go through needs attention too
  // A rise usually shows up with the payment itself, so look at automatic and just-paid bills too, not only the ones still to pay.
  const rises = [...data.bills, ...data.automatic, ...data.paid.filter((x) => !x.automatic)].filter(wentUp).length;
  const tools = data.bills.length >= TOOLS_FROM || filter !== "all" || q !== "";
  const alert = [unseen > 0 && `${unseen} bill${unseen === 1 ? " was" : "s were"} due and not seen yet`, rises > 0 && `${rises} price${rises === 1 ? "" : "s"} went up`].filter(Boolean).join(" · ");
  return (
    <Section id="bills" title="Upcoming bills" defaultOpen alert={alert || null}
      summary={<>{moneyIn(next7.total, cur)} in 7 days · {moneyIn(next30.total, cur)} in 30 days{skipped > 0 ? ` + ${skipped} without a rate` : ""}</>}>
      {err && <p className="bad small">{err}</p>}
      <div className="stats">
        <div><span className="muted small">Still to pay, 30 days</span><b>{moneyIn(next30.open, cur)}</b></div>
        {next30.paidAgain > 0 && <div><span className="muted small">Paid, due again</span><b>{moneyIn(next30.paidAgain, cur)}</b></div>}
        {next30.automatic > 0 && <div><span className="muted small">Automatic</span><b>{moneyIn(next30.automatic, cur)}</b></div>}
        <div><span className="muted small">Total, 30 days</span><b>{moneyIn(next30.total, cur)}</b></div>
        <div><span className="muted small">Subscriptions a year</span><b>{moneyIn([...data.bills, ...data.automatic].filter((x) => x.isSubscription && x.amountBase !== null).reduce((t, x) => t + x.yearlyCost * (x.amountBase! / x.amount), 0), cur)}</b></div>
      </div>
      {tools && <div className="controls">
        <input className="search" type="search" placeholder="Search bills" aria-label="Search bills" value={q} onChange={(e) => setQ(e.target.value)} />
        <Chips label="Filter bills" value={filter} onChange={setFilter} options={[
          { v: "all", label: "All", n: data.bills.length }, { v: "overdue", label: "Not seen yet", n: overdue },
          { v: "subs", label: "Subscriptions", n: data.bills.filter((x) => x.isSubscription).length }, { v: "changes", label: "Price changes", n: data.bills.filter((x) => x.priceChange).length }]} />
        <label className="field"><span className="muted small">Sort by</span>
          <select value={`${sort.key}:${sort.dir}`} onChange={(e) => { const [k, d] = e.target.value.split(":"); sort.set(k as BSort, d as "asc" | "desc"); }}>
            <option value="date:asc">Due date, soonest</option><option value="date:desc">Due date, latest</option><option value="amount:desc">Amount, high to low</option><option value="amount:asc">Amount, low to high</option><option value="name:asc">Name, A to Z</option>
          </select></label>
      </div>}
      <div className="row toolbar">
        <span className="grow" />
        {[30, 90].map((d) => <button key={d} className={`seg ${days === d ? "on" : ""}`} aria-pressed={days === d} onClick={() => setDays(d)}>{d} days</button>)}
        <button className="seg" onClick={() => setEdit("new")}>Add bill</button>
      </div>
      {edit === "new" && <BillForm onCancel={() => setEdit(null)} onSave={(v) => run(api("/bills", { method: "POST", body: JSON.stringify(v) }))} base={cur} />}
      {data.bills.length > 0 && !shown.length && <p className="muted small">No bills match. Clear the search or filter.</p>}
      {!data.bills.length && edit !== "new" && <EmptyState title="No upcoming bills" action={<button className="btn-primary" onClick={() => setEdit("new")}>Add a bill</button>}>
        Repeated payments will appear here as they are detected. You can also add a bill yourself.
      </EmptyState>}
      <ul className="list bills">
        {shown.map((b) => {
          const open = more === b.id;
          const up = b.priceChange && b.priceChange.to > b.priceChange.from;
          const wait = waiting.get(b.id), link = payLink(wait?.payment_link);
          const paid = !b.overdue && b.lastPaid && daysAgo(b.lastPaid) >= 0 && daysAgo(b.lastPaid) <= 10;
          return (
            <li key={b.id} className="bill">
              {edit === b.id ? <BillForm bill={b} base={cur} onCancel={() => setEdit(null)} onSave={(v) => patch(b.id, b.source === "manual" ? v : { ...(v.amount !== b.amount ? { amount: v.amount, currency: b.currency } : {}), ...(v.nextDate !== b.nextDate ? { nextDate: v.nextDate } : {}), // only what changed: a saved amount would hide later price rises
                  ...(v.payeeIban !== (b.payeeIban ?? "") ? { payeeIban: v.payeeIban } : {}), ...(v.payeeReference !== (b.payeeReference ?? "") ? { payeeReference: v.payeeReference } : {}) })} /> : <>
                <button className="billmain" aria-expanded={open} onClick={() => setMore(open ? null : b.id)}>
                  <span className="date muted">{shortDate(b.nextDate)}</span>
                  <span className="grow">{b.name}
                    {b.occurrences30 > 1 && <span className="muted small"> {b.occurrences30}× in 30 days</span>}
                    {b.overdue && <span className="chip bad">not seen yet</span>}
                    {b.priceChange && <span className={`chip ${up ? "bad" : "good"}`}>{up ? "price up" : "price down"}</span>}
                    {paid && <span className="chip good">paid {shortDate(b.lastPaid!)}</span>}
                    {wait && !paid && <span className="chip">{wait.status === "awaiting_approval" ? "awaiting approval" : "waiting for bank"}</span>}
                  </span>
                  <b>{b.amountBase === null ? moneyIn(b.amount, b.currency) : moneyIn(b.amountBase, cur)}</b>
                </button>
                {open && <div className="billdetail">
                  <p className="muted small">{FREQ[b.frequency] ?? b.frequency}{b.isSubscription ? " · subscription" : ""}{b.source === "manual" ? " · added by you" : b.edited ? " · edited" : ""}
                    {b.currency !== cur && b.amountBase !== null && ` · ${moneyIn(b.amount, b.currency)}`}
                    {b.isSubscription && b.yearlyCost > 0 && ` · ${moneyIn(b.yearlyCost, b.currency)} a year`}</p>
                  {b.priceChange && <p className={`small ${up ? "bad" : "good"}`}>Went {up ? "up" : "down"} from {moneyIn(b.priceChange.from, b.currency)} to {moneyIn(b.priceChange.to, b.currency)}.</p>}
                  {b.overdue && <p className="small bad">This was due and has not shown up in your bank yet.</p>}
                  {link && !paid && <p className="small">You opened a payment link for this bill. <a href={link.url} target="_blank" rel="noopener noreferrer">Open the {link.provider} link again</a></p>}
                  <div className="row">
                    <button className="seg on" title="Show a QR code and copy fields to pay in your own bank app" onClick={() => setPaying(b)}>Pay</button>
                    <button className="seg" title="Copy payee, IBAN, amount and reference to pay in your bank app" onClick={() => { copyDetails(b).then(() => { setCopied(b.id); setTimeout(() => setCopied(null), 2000); }).catch(() => setErr("Could not copy")); }}>{copied === b.id ? "Copied" : "Copy details"}</button>
                    <button className="seg" onClick={() => setEdit(b.id)}>Edit</button>
                    <button className="seg" title="Taken from your account without you paying it: moves to Automatic payments, still counted in the cash-flow forecast" onClick={() => patch(b.id, { automatic: true })}>Paid automatically</button>
                    {varies(b)}
                    <button className="seg" onClick={() => patch(b.id, { hidden: true })}>Hide</button>
                  </div>
                  {b.looksAutomatic && <p className="muted small">Looks automatic (no payee account on record, like a card or direct debit). <button className="seg" onClick={() => patch(b.id, { automatic: true })}>Yes, automatic</button> <button className="seg" onClick={() => patch(b.id, { automatic: false })}>No, I pay it</button></p>}
                </div>}
              </>}
            </li>
          );
        })}
      </ul>
      {paying && <PayDrawer bill={paying} onClose={() => setPaying(null)} onRecorded={() => { loadWaiting(); onChange?.(); }} />}
      {data.paid.length > 0 && <Section id="bills-paid" nested title="Paid recently" summary={`${data.paid.length} payment${data.paid.length === 1 ? "" : "s"}${next30.paidAgain > 0 ? ` · ${moneyIn(next30.paidAgain, cur)} due again in 30 days` : ""}`}>
        <p className="muted small">Seen in your bank during the last 10 days, with the next due date alongside.</p>
        <ul className="list">{data.paid.map((b) => (
          <li key={b.id}><span className="date muted">{shortDate(b.lastPaid!)}</span><span className="grow">{b.name}<span className="chip good">paid</span><PriceUp b={b} /><span className="muted small"> next {shortDate(b.nextDate)}{b.occurrences30 > 1 ? `, ${b.occurrences30}× in 30 days` : ""}</span></span>
            <b>{b.amountBase === null ? moneyIn(b.amount, b.currency) : moneyIn(b.amountBase, cur)}</b></li>))}</ul>
      </Section>}
      {data.automatic.length > 0 && <Section id="bills-automatic" nested title="Automatic payments" summary={`${data.automatic.length} · ${moneyIn(next30.automatic, cur)} in 30 days`}>
        <p className="muted small">Card payments, direct debits, and standing orders still count in your cash-flow forecast.</p>
        <ul className="list autobills">{data.automatic.map((b) => (
          <li key={b.id}><span className="date muted">{shortDate(b.nextDate)}</span><span className="grow">{b.name}{b.occurrences30 > 1 && <span className="muted small"> {b.occurrences30}× in 30 days</span>}{b.overdue && <span className="chip bad">not seen yet</span>}<PriceUp b={b} /></span>
            {b.automaticWhy && <span className="chip">{WHY[b.automaticWhy] ?? b.automaticWhy}</span>}
            <b>{b.amountBase === null ? moneyIn(b.amount, b.currency) : moneyIn(b.amountBase, cur)}</b>
            {varies(b)}
            <button className="seg" title="Wrong? Show it in Upcoming bills again and stop guessing" onClick={() => patch(b.id, { automatic: false })}>I pay this</button></li>))}</ul>
      </Section>}
      {data.hidden.length > 0 && <Section id="bills-hidden" nested title="Hidden bills" summary={`${data.hidden.length}`}>
        <ul className="list">{data.hidden.map((b) => (
          <li key={b.id}><span className="grow muted">{b.name}</span><button className="seg" onClick={() => patch(b.id, { hidden: false })}>Restore</button>
            {b.source === "manual" && <button className="seg" onClick={() => run(api(`/bills/${enc(b.id)}`, { method: "DELETE" }))}>Delete</button>}</li>))}</ul>
      </Section>}
    </Section>
  );
}

type Vals = { name: string; amount: number; currency: string; frequency: string; nextDate: string; payeeIban: string; payeeReference: string };
function BillForm({ bill, base, onSave, onCancel }: { bill?: Bill; base: string; onSave: (v: Vals) => void; onCancel: () => void }) {
  const detected = bill?.source === "detected";
  const [name, setName] = useState(bill?.name ?? "");
  const [amount, setAmount] = useState(bill ? String(bill.amount) : "");
  const [currency, setCurrency] = useState(bill?.currency ?? base);
  const [frequency, setFrequency] = useState(bill?.frequency ?? "MONTHLY");
  const [nextDate, setNextDate] = useState(bill?.nextDate ?? new Date().toISOString().slice(0, 10));
  const [iban, setIban] = useState(bill?.payeeIban ?? "");
  const [payRef, setPayRef] = useState(bill?.payeeReference ?? "");
  const kid = currency.toUpperCase() === "NOK" ? kidHint(payRef) : null; // a hint only: some KIDs have no check digit, so it never blocks saving
  const n = Number(amount.replace(",", "."));
  const ibanOk = !iban.trim() || /^\d{4}[ .]?\d{2}[ .]?\d{5}$/.test(iban.trim()) || /^[A-Za-z]{2}\d{2}[A-Za-z0-9 ]{11,40}$/.test(iban.trim());
  const ok = ibanOk && name.trim() && n > 0 && /^\d{4}-\d{2}-\d{2}$/.test(nextDate) && /^[A-Za-z]{3}$/.test(currency);
  return (
    <form className="billform" onSubmit={(e) => { e.preventDefault(); if (ok) onSave({ name: name.trim(), amount: n, currency: currency.toUpperCase(), frequency, nextDate, payeeIban: iban.trim(), payeeReference: payRef.trim() }); }}>
      <input aria-label="Name" placeholder="Name (e.g. Rent)" value={name} disabled={detected} onChange={(e) => setName(e.target.value)} />
      <input aria-label="Amount" inputMode="decimal" placeholder="Amount" value={amount} onChange={(e) => setAmount(e.target.value)} />
      {bill && bill.currency !== base && <span className="muted small">{bill.currency}</span>}
      {!bill && <input aria-label="Currency" maxLength={3} value={currency} onChange={(e) => setCurrency(e.target.value)} />}
      <select aria-label="How often" value={frequency} disabled={detected} onChange={(e) => setFrequency(e.target.value)}>
        {Object.entries(FREQ).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      <input aria-label="Next date" type="date" value={nextDate} onChange={(e) => setNextDate(e.target.value)} />
      <input aria-label="Payee IBAN or Norwegian account number (optional)" placeholder="IBAN or Norwegian account" value={iban} onChange={(e) => setIban(e.target.value)} aria-invalid={!ibanOk} />
      <input aria-label="Payment reference (optional)" placeholder="Reference or KID (optional)" maxLength={140} value={payRef} onChange={(e) => setPayRef(e.target.value)} />
      <span className={`small kidhint ${kid?.ok ? "good" : "bad"}`} aria-live="polite">{kid?.text}</span>
      <button className="seg on" disabled={!ok}>Save</button>
      <button type="button" className="seg" onClick={onCancel}>Cancel</button>
    </form>
  );
}
