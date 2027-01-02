import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { moneyIn, shortDate } from "./format";

type Settings = { serverEnabled: boolean; enabled: boolean; maxPerPayment: number; maxPerDay: number; currency: string; providerConnected: boolean; provider?: string | null; providerProblem?: string | null };
type Payee = { id: string; name: string; iban: string; usable: boolean; usable_after: string };
type Draft = { id: string; amount: number; currency: string; reference: string | null; status: string; error: string | null; created_at: string; payee: string; iban_last4: string };
const errText = (e: unknown) => { const m = String((e as Error).message ?? e); try { return JSON.parse(m.replace(/^\d+ /, "")).error ?? m; } catch { return m; } };

/** Payments: off by default, saved payees only, limits, and a confirm step that repeats the amount and the IBAN ending. No bank is connected for payments yet. */
export function Pay() {
  const [s, setS] = useState<Settings | null>(null);
  const [payees, setPayees] = useState<Payee[]>([]);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [prepared, setPrepared] = useState<{ id: string; amount: number; payee: Payee } | null>(null);
  const load = useCallback(() => {
    Promise.all([api<Settings>("/pay/settings"), api<Payee[]>("/pay/payees"), api<Draft[]>("/pay/drafts")])
      .then(([a, b, c]) => { setS(a); setPayees(b); setDrafts(c); }).catch((e) => setMsg(errText(e)));
  }, []);
  useEffect(load, [load]);
  const run = async (p: Promise<unknown>) => { try { await p; setMsg(null); load(); } catch (e) { setMsg(errText(e)); } };
  if (!s) return <section className="card" id="pay"><h2>Payments</h2>{msg ? <p className="bad small">{msg}</p> : <p className="muted small">Loading…</p>}</section>;
  const on = s.serverEnabled && s.enabled;
  return (
    <section className="card" id="pay">
      <div className="row"><h2 className="grow">Payments</h2>
        <button className={`seg ${on ? "on" : ""}`} disabled={!s.serverEnabled} onClick={() => run(api("/pay/settings", { method: "PATCH", body: JSON.stringify({ enabled: !s.enabled }) }))}>{on ? "On" : "Off"}</button></div>
      <p className="muted small">{!s.serverEnabled ? "Switched off on this server (PAYMENTS_ENABLED). " : ""}{s.providerConnected ? "bunq is connected: a payment only creates a draft that you accept in the bunq app." : `No bank is connected for payments, so nothing can be sent.${s.providerProblem ? " (" + s.providerProblem + ")" : ""}`} Limits: {moneyIn(s.maxPerPayment, s.currency)} per payment, {moneyIn(s.maxPerDay, s.currency)} per day.</p>
      {msg && <p className="bad small">{msg}</p>}
      <h3>Payees</h3>
      <PayeeForm onAdd={(name, iban) => run(api("/pay/payees", { method: "POST", body: JSON.stringify({ name, iban }) }))} />
      <ul className="list">{payees.map((p) => (
        <li key={p.id}><span className="grow">{p.name} <span className="muted small">· …{p.iban.slice(-4)}{p.usable ? "" : ` · can be paid from ${shortDate(p.usable_after)}`}</span></span>
          {p.usable && on && <button className="seg" onClick={() => setPrepared({ id: "", amount: 0, payee: p })}>Pay</button>}
          <button className="seg" onClick={() => run(api(`/pay/payees/${p.id}`, { method: "DELETE" }))}>Remove</button></li>))}</ul>
      {prepared && <PayForm payee={prepared.payee} prepared={prepared.id ? prepared : null} onCancel={() => setPrepared(null)}
        onPrepare={async (amount, reference) => { try { const r = await api<{ id: string }>("/pay/drafts", { method: "POST", body: JSON.stringify({ payeeId: prepared.payee.id, amount, reference: reference || null }) }); setPrepared({ ...prepared, id: r.id, amount }); setMsg(null); } catch (e) { setMsg(errText(e)); } }}
        onConfirm={async (amount, last4) => { try { const r = await api<{ error?: string; message?: string }>(`/pay/drafts/${prepared.id}/confirm`, { method: "POST", body: JSON.stringify({ amount, ibanLast4: last4 }) }); setMsg(r.error ?? r.message ?? null); } catch (e) { setMsg(errText(e)); } setPrepared(null); load(); }} />}
      <h3>Log</h3>
      {!drafts.length ? <p className="muted small">No payment attempts yet.</p> : <ul className="list">{drafts.map((d) => (
        <li key={d.id}><span className="date">{shortDate(d.created_at)}</span><span className="grow">{d.payee} <span className="muted small">· …{d.iban_last4} · {d.status}{d.error ? ` · ${d.error}` : ""}</span></span><span>{moneyIn(d.amount, d.currency)}</span></li>))}</ul>}
    </section>
  );
}

function PayeeForm({ onAdd }: { onAdd: (name: string, iban: string) => void }) {
  const [name, setName] = useState(""), [iban, setIban] = useState("");
  return (<form className="billform" onSubmit={(e) => { e.preventDefault(); if (name.trim() && iban.trim()) { onAdd(name.trim(), iban.trim()); setName(""); setIban(""); } }}>
    <input aria-label="Payee name" placeholder="Payee name" value={name} onChange={(e) => setName(e.target.value)} />
    <input aria-label="Payee IBAN" placeholder="IBAN" value={iban} onChange={(e) => setIban(e.target.value)} />
    <button className="seg" disabled={!name.trim() || !iban.trim()}>Save payee (usable after 24 h)</button></form>);
}

function PayForm({ payee, prepared, onPrepare, onConfirm, onCancel }: { payee: Payee; prepared: { id: string; amount: number } | null;
  onPrepare: (amount: number, reference: string) => void; onConfirm: (amount: number, last4: string) => void; onCancel: () => void }) {
  const [amount, setAmount] = useState(""), [ref, setRef] = useState(""), [again, setAgain] = useState(""), [last4, setLast4] = useState("");
  const n = Number(amount.replace(",", "."));
  if (!prepared) return (<form className="billform" onSubmit={(e) => { e.preventDefault(); if (n > 0) onPrepare(n, ref.trim()); }}>
    <span className="grow">Pay {payee.name}</span>
    <input aria-label="Amount" inputMode="decimal" placeholder="Amount" value={amount} onChange={(e) => setAmount(e.target.value)} />
    <input aria-label="Reference" placeholder="Reference (optional)" maxLength={140} value={ref} onChange={(e) => setRef(e.target.value)} />
    <button className="seg on" disabled={!(n > 0)}>Prepare</button><button type="button" className="seg" onClick={onCancel}>Cancel</button></form>);
  return (<form className="billform" onSubmit={(e) => { e.preventDefault(); onConfirm(Number(again.replace(",", ".")), last4.trim()); }}>
    <span className="grow">Confirm {moneyIn(prepared.amount, "EUR")} to {payee.name}. Type the amount again and the last 4 characters of the IBAN.</span>
    <input aria-label="Repeat the amount" inputMode="decimal" placeholder="Amount again" value={again} onChange={(e) => setAgain(e.target.value)} />
    <input aria-label="Last 4 characters of the IBAN" maxLength={4} placeholder="IBAN ends with" value={last4} onChange={(e) => setLast4(e.target.value)} />
    <button className="seg on" disabled={!again || last4.length !== 4}>Confirm</button><button type="button" className="seg" onClick={onCancel}>Cancel</button></form>);
}
