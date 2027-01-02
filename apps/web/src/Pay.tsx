import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { moneyIn, shortDate } from "./format";
import { Section } from "./Section";
import { EmptyState, ErrorCard, LoadingCard } from "./ui";

type Settings = { serverEnabled: boolean; enabled: boolean; maxPerPayment: number; maxPerDay: number; currency: string; providerConnected: boolean; provider?: string | null; providerProblem?: string | null };
type Payee = { id: string; name: string; iban: string; usable: boolean; usable_after: string };
type Draft = { id: string; amount: number; currency: string; reference: string | null; status: string; error: string | null; created_at: string; payee: string; iban_last4: string };
const errText = (e: unknown) => { const m = String((e as Error).message ?? e); try { return JSON.parse(m.replace(/^\d+ /, "")).error ?? m; } catch { return m; } };

/** Payments: off by default, saved payees only, limits, and a confirm step that repeats the amount and the IBAN ending. */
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
  if (!s) return msg ? <ErrorCard id="pay" title="Payments" message={msg} /> : <LoadingCard id="pay" label="Loading payment settings" height={180} />;
  const on = s.serverEnabled && s.enabled;
  return (
    <Section id="pay" title="Payments" summary={!s.serverEnabled ? "Unavailable on this server" : on ? "Draft payments enabled" : "Draft payments off"}>
      <div className="payment-status">
        <div><span className="eyebrow">Payment controls</span><h3>{s.providerConnected ? "Drafts with bank approval" : "No payment provider connected"}</h3>
          <p className="muted small">{s.providerConnected ? "Each payment creates a draft that you accept in the bunq app." : `Nothing can be sent until a payment provider is connected.${s.providerProblem ? ` ${s.providerProblem}` : ""}`}</p></div>
        <button className={`seg ${on ? "on" : ""}`} aria-label="Draft payments" aria-pressed={on} disabled={!s.serverEnabled} onClick={() => run(api("/pay/settings", { method: "PATCH", body: JSON.stringify({ enabled: !s.enabled }) }))}>{on ? "On" : "Off"}</button>
      </div>
      {!s.serverEnabled && <p className="notice small">Payments are switched off on this server.</p>}
      <div className="stats payment-limits">
        <div><span className="muted small">Per payment</span><b>{moneyIn(s.maxPerPayment, s.currency)}</b></div>
        <div><span className="muted small">Per day</span><b>{moneyIn(s.maxPerDay, s.currency)}</b></div>
        <div><span className="muted small">Saved payees</span><b>{payees.length}</b></div>
      </div>
      {msg && <p className="notice bad small" role="alert">{msg}</p>}
      <div className="block"><h3>Saved payees</h3>
        <PayeeForm onAdd={(name, iban) => run(api("/pay/payees", { method: "POST", body: JSON.stringify({ name, iban }) }))} />
        {!payees.length ? <EmptyState title="No saved payees">Add a payee above. New payees become eligible for draft payments after 24 hours.</EmptyState> : <ul className="list">{payees.map((p) => (
          <li key={p.id}><span className="grow">{p.name} <span className="muted small">· …{p.iban.slice(-4)}{p.usable ? "" : ` · can be paid from ${shortDate(p.usable_after)}`}</span></span>
            {p.usable && on && <button className="btn-primary" onClick={() => setPrepared({ id: "", amount: 0, payee: p })}>Pay</button>}
            <button className="seg" onClick={() => run(api(`/pay/payees/${p.id}`, { method: "DELETE" }))}>Remove</button></li>))}</ul>}
      </div>
      {prepared && <div className="payment-prepare"><PayForm payee={prepared.payee} prepared={prepared.id ? prepared : null} onCancel={() => setPrepared(null)}
        onPrepare={async (amount, reference) => { try { const r = await api<{ id: string }>("/pay/drafts", { method: "POST", body: JSON.stringify({ payeeId: prepared.payee.id, amount, reference: reference || null }) }); setPrepared({ ...prepared, id: r.id, amount }); setMsg(null); } catch (e) { setMsg(errText(e)); } }}
        onConfirm={async (amount, last4) => { try { const r = await api<{ error?: string; message?: string }>(`/pay/drafts/${prepared.id}/confirm`, { method: "POST", body: JSON.stringify({ amount, ibanLast4: last4 }) }); setMsg(r.error ?? r.message ?? null); } catch (e) { setMsg(errText(e)); } setPrepared(null); load(); }} /></div>}
      <div className="block"><h3>Payment activity</h3>
        {!drafts.length ? <p className="muted small">No payment attempts yet.</p> : <ul className="list">{drafts.map((d) => (
          <li key={d.id}><span className="date">{shortDate(d.created_at)}</span><span className="grow">{d.payee} <span className="muted small">· …{d.iban_last4} · {d.status.replace(/_/g, " ")}{d.error ? ` · ${d.error}` : ""}</span></span><span>{moneyIn(d.amount, d.currency)}</span></li>))}</ul>}
      </div>
    </Section>
  );
}

function PayeeForm({ onAdd }: { onAdd: (name: string, iban: string) => void }) {
  const [name, setName] = useState(""), [iban, setIban] = useState("");
  return (<form className="payee-form" onSubmit={(e) => { e.preventDefault(); if (name.trim() && iban.trim()) { onAdd(name.trim(), iban.trim()); setName(""); setIban(""); } }}>
    <label className="field"><span className="muted small">Name</span><input aria-label="Payee name" placeholder="e.g. Landlord" value={name} onChange={(e) => setName(e.target.value)} /></label>
    <label className="field"><span className="muted small">IBAN</span><input aria-label="Payee IBAN" placeholder="NL00 BANK 0000 0000 00" value={iban} onChange={(e) => setIban(e.target.value)} /></label>
    <button className="btn-primary" disabled={!name.trim() || !iban.trim()}>Save payee</button></form>);
}

function PayForm({ payee, prepared, onPrepare, onConfirm, onCancel }: { payee: Payee; prepared: { id: string; amount: number } | null;
  onPrepare: (amount: number, reference: string) => void; onConfirm: (amount: number, last4: string) => void; onCancel: () => void }) {
  const [amount, setAmount] = useState(""), [ref, setRef] = useState(""), [again, setAgain] = useState(""), [last4, setLast4] = useState("");
  const n = Number(amount.replace(",", "."));
  if (!prepared) return (<form className="billform" onSubmit={(e) => { e.preventDefault(); if (n > 0) onPrepare(n, ref.trim()); }}>
    <span className="grow">Pay {payee.name}</span>
    <input aria-label="Amount" inputMode="decimal" placeholder="Amount" value={amount} onChange={(e) => setAmount(e.target.value)} />
    <input aria-label="Reference" placeholder="Reference (optional)" maxLength={140} value={ref} onChange={(e) => setRef(e.target.value)} />
    <button className="btn-primary" disabled={!(n > 0)}>Prepare</button><button type="button" className="seg" onClick={onCancel}>Cancel</button></form>);
  return (<form className="billform" onSubmit={(e) => { e.preventDefault(); onConfirm(Number(again.replace(",", ".")), last4.trim()); }}>
    <span className="grow">Confirm {moneyIn(prepared.amount, "EUR")} to {payee.name}. Type the amount again and the last 4 characters of the IBAN.</span>
    <input aria-label="Repeat the amount" inputMode="decimal" placeholder="Amount again" value={again} onChange={(e) => setAgain(e.target.value)} />
    <input aria-label="Last 4 characters of the IBAN" maxLength={4} placeholder="IBAN ends with" value={last4} onChange={(e) => setLast4(e.target.value)} />
    <button className="btn-primary" disabled={!again || last4.length !== 4}>Confirm</button><button type="button" className="seg" onClick={onCancel}>Cancel</button></form>);
}
