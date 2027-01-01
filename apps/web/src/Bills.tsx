import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { moneyIn, shortDate } from "./format";

type Bill = { id: string; source: "detected" | "manual"; name: string; amount: number; currency: string; amountBase: number | null; frequency: string; nextDate: string;
  isSubscription: boolean; hidden: boolean; edited: boolean; overdue: boolean;
  priceChange: { from: number; to: number } | null; yearlyCost: number };
type Totals = { total: number; skipped: number };
type Data = { currency: string; days: number; bills: Bill[]; hidden: Bill[]; totals: { next7: Totals; next30: Totals } };

const FREQ: Record<string, string> = { WEEKLY: "weekly", BIWEEKLY: "every 2 weeks", SEMI_MONTHLY: "twice a month", MONTHLY: "monthly", ANNUALLY: "yearly" };
const enc = encodeURIComponent;

/** Upcoming bills: guesses from your history with your fixes on top. Edits are stored separately, so syncs never undo them. */
export function Bills({ reloadKey, onChange }: { reloadKey: number; onChange?: () => void }) {
  const [days, setDays] = useState(30);
  const [data, setData] = useState<Data | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [edit, setEdit] = useState<string | null>(null); // bill id being edited, or "new"
  const [showHidden, setShowHidden] = useState(false);
  const load = useCallback(() => { api<Data>(`/bills?days=${days}`).then((d) => { setData(d); setErr(null); }).catch((e) => setErr(String(e.message ?? e))); }, [days]);
  useEffect(load, [load, reloadKey]);

  const run = async (p: Promise<unknown>) => { try { await p; setEdit(null); load(); onChange?.(); } catch (e) { setErr(String((e as Error).message ?? e)); } };
  const patch = (id: string, body: object) => run(api(`/bills/${enc(id)}`, { method: "PATCH", body: JSON.stringify(body) }));

  if (!data) return err ? <section className="card"><p className="bad small">{err}</p></section> : <section className="card skel" style={{ minHeight: 300 }} aria-busy="true" aria-label="Loading bills" />;
  const cur = data.currency;
  const sum = (t: Totals) => <>{moneyIn(t.total, cur)}{t.skipped > 0 && <span className="muted small"> + {t.skipped} without a rate</span>}</>;
  return (
    <section className="card bills" id="bills">
      <div className="row">
        <h2 className="grow">Upcoming bills</h2>
        {[30, 90].map((d) => <button key={d} className={`seg ${days === d ? "on" : ""}`} onClick={() => setDays(d)}>{d} days</button>)}
        <button className="seg" onClick={() => setEdit("new")}>Add bill</button>
      </div>
      {err && <p className="bad small">{err}</p>}
      <div className="tiles two">
        <div className="tile"><div className="muted small">Next 7 days</div><div className="big">{sum(data.totals.next7)}</div></div>
        <div className="tile"><div className="muted small">Next 30 days</div><div className="big">{sum(data.totals.next30)}</div></div>
      </div>
      {edit === "new" && <BillForm onCancel={() => setEdit(null)} onSave={(b) => run(api("/bills", { method: "POST", body: JSON.stringify(b) }))} base={cur} />}
      {!data.bills.length && <p className="muted small">No bills found in the next {days} days. Bills are guessed from payments that repeat in your history; add the ones it can't see.</p>}
      <ul className="list">
        {data.bills.map((b) => (
          <li key={b.id}>
            {edit === b.id ? <BillForm bill={b} base={cur} onCancel={() => setEdit(null)} onSave={(v) => patch(b.id, b.source === "manual" ? v : { amount: v.amount, nextDate: v.nextDate })} /> : <>
              <span className="date">{shortDate(b.nextDate)}</span>
              <span className="grow">{b.name}
                <span className="muted small"> · {FREQ[b.frequency] ?? b.frequency}{b.isSubscription ? " · subscription" : ""}{b.source === "manual" ? " · added by you" : b.edited ? " · edited" : ""}</span>
                {b.priceChange && <span className={`small ${b.priceChange.to > b.priceChange.from ? "bad" : "good"}`}> · {b.priceChange.to > b.priceChange.from ? "went up" : "went down"} from {moneyIn(b.priceChange.from, cur)} to {moneyIn(b.priceChange.to, cur)}</span>}
                {b.isSubscription && b.yearlyCost > 0 && <span className="muted small"> · {moneyIn(b.yearlyCost, b.currency)} a year</span>}
                {b.overdue && <span className="bad small"> · was due, not seen yet</span>}
              </span>
              <span>{b.amountBase === null ? moneyIn(b.amount, b.currency) : moneyIn(b.amountBase, cur)}
                {b.currency !== cur && b.amountBase !== null && <span className="muted small"> ({moneyIn(b.amount, b.currency)})</span>}</span>
              <button className="seg" onClick={() => setEdit(b.id)}>Edit</button>
              <button className="seg" onClick={() => patch(b.id, { hidden: true })}>Hide</button>
            </>}
          </li>
        ))}
      </ul>
      {data.hidden.length > 0 && <>
        <button className="seg" onClick={() => setShowHidden(!showHidden)}>{showHidden ? "Hide" : "Show"} {data.hidden.length} hidden</button>
        {showHidden && <ul className="list">{data.hidden.map((b) => (
          <li key={b.id}><span className="grow muted">{b.name}</span><button className="seg" onClick={() => patch(b.id, { hidden: false })}>Restore</button>
            {b.source === "manual" && <button className="seg" onClick={() => run(api(`/bills/${enc(b.id)}`, { method: "DELETE" }))}>Delete</button>}</li>))}</ul>}
      </>}
    </section>
  );
}

type Vals = { name: string; amount: number; currency: string; frequency: string; nextDate: string };
function BillForm({ bill, base, onSave, onCancel }: { bill?: Bill; base: string; onSave: (v: Vals) => void; onCancel: () => void }) {
  const detected = bill?.source === "detected";
  const [name, setName] = useState(bill?.name ?? "");
  const [amount, setAmount] = useState(bill ? String(bill.amount) : "");
  const [currency, setCurrency] = useState(bill?.currency ?? base);
  const [frequency, setFrequency] = useState(bill?.frequency ?? "MONTHLY");
  const [nextDate, setNextDate] = useState(bill?.nextDate ?? new Date().toISOString().slice(0, 10));
  const n = Number(amount.replace(",", "."));
  const ok = name.trim() && n > 0 && /^\d{4}-\d{2}-\d{2}$/.test(nextDate) && /^[A-Za-z]{3}$/.test(currency);
  return (
    <form className="billform" onSubmit={(e) => { e.preventDefault(); if (ok) onSave({ name: name.trim(), amount: n, currency: currency.toUpperCase(), frequency, nextDate }); }}>
      <input aria-label="Name" placeholder="Name (e.g. Rent)" value={name} disabled={detected} onChange={(e) => setName(e.target.value)} />
      <input aria-label="Amount" inputMode="decimal" placeholder="Amount" value={amount} onChange={(e) => setAmount(e.target.value)} />
      {!bill && <input aria-label="Currency" maxLength={3} value={currency} onChange={(e) => setCurrency(e.target.value)} />}
      <select aria-label="How often" value={frequency} disabled={detected} onChange={(e) => setFrequency(e.target.value)}>
        {Object.entries(FREQ).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      <input aria-label="Next date" type="date" value={nextDate} onChange={(e) => setNextDate(e.target.value)} />
      <button className="seg on" disabled={!ok}>Save</button>
      <button type="button" className="seg" onClick={onCancel}>Cancel</button>
    </form>
  );
}
