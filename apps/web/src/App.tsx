import { useCallback, useEffect, useState } from "react";
import { ThemeToggle } from "./Theme";
import { api, SIGNED_OUT } from "./api";
import { ConnectBank, useEbCallback, type BankItem } from "./ConnectBank";
import { Banks } from "./Banks";
import { Bills } from "./Bills";
import { Pay } from "./Pay";
import { CashFlow } from "./CashFlow";
import { Spending } from "./Spending";
import { Summary } from "./Summary";
import { Accounts } from "./Accounts";
import { Transactions } from "./Transactions";
import "./styles.css";

type Item = BankItem & { status: string; last_synced_at: string | null; consent_expires_at: string | null };
const NAV = [["overview", "Overview"], ["cashflow", "Cash flow"], ["bills", "Bills"], ["spending", "Spending"], ["accounts", "Accounts"], ["transactions", "Transactions"], ["banks", "Banks"], ["pay", "Payments"]] as const;

export function App() {
  const [items, setItems] = useState<Item[]>([]);
  const [reloadKey, setReloadKey] = useState(0);
  const [billsKey, setBillsKey] = useState(0); // bumps when a bill is edited so the cash-flow chart redraws
  const [active, setActive] = useState(() => location.hash.slice(1) || "overview");
  const [signedOut, setSignedOut] = useState(false);
  useEffect(() => {
    const on = () => setSignedOut(true);
    window.addEventListener(SIGNED_OUT, on);
    return () => window.removeEventListener(SIGNED_OUT, on);
  }, []);
  const load = useCallback(() => {
    api<Item[]>("/items").then(setItems).catch(console.error);
    setReloadKey((k) => k + 1);
  }, []);
  useEffect(load, [load]);
  useEffect(() => {
    const update = () => setActive(location.hash.slice(1) || "overview");
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  const ebStatus = useEbCallback(load);
  if (signedOut) return (
    <main className="app-shell">
      <section className="card" role="alert">
        <h2>You are signed out</h2>
        <p>Your sign-in token is missing or has expired. Your bank connections and data are not affected.</p>
        <p className="muted small">Create a new token with <code>npm -w apps/api run devtoken</code> and the same email as before, save it in this browser as described in docs/RUNNING.md, then reload.</p>
        <button className="btn-primary" onClick={() => window.location.reload()}>Reload</button>
      </section>
    </main>
  );
  return (
    <main className="app-shell">
      <header className="app-header">
        <a className="brand" href="#overview" aria-label="Smart Treasury overview">
          <span className="brand-mark" aria-hidden="true"><svg viewBox="0 0 32 32"><path d="M7 12.5h18M9 12.5v10m7-10v10m7-10v10M6 23.5h20M16 5l11 5H5l11-5Z" /></svg></span>
          <div><h1>Smart Treasury</h1><span className="brand-sub">Your personal finance workspace</span></div>
        </a>
        <div className="header-actions"><ThemeToggle /><ConnectBank onDone={load} /></div>
      </header>
      {ebStatus && <div className="banner">{ebStatus}</div>}
      {items.filter((i) => i.status === "needs_reauth").map((i) => (
        <div className="banner" key={i.id}><span className="grow">{i.institution_name} needs you to approve access again.</span><ConnectBank item={i} onDone={load} /></div>
      ))}
      {items.filter((i) => i.status !== "needs_reauth" && i.consent_expires_at && Date.parse(i.consent_expires_at) - Date.now() < 14 * 86_400_000).map((i) => {
        const d = Math.max(0, Math.floor((Date.parse(i.consent_expires_at!) - Date.now()) / 86_400_000));
        return <div className="banner" key={`c${i.id}`}><span className="grow">{i.institution_name} access ends in {d} day{d === 1 ? "" : "s"}. Reconnect before then so updates keep coming.</span><ConnectBank item={i} onDone={load} /></div>;
      })}
      <nav className="subnav" aria-label="Dashboard sections">
        {NAV.map(([id, label]) => <a key={id} href={`#${id}`} aria-current={active === id ? "location" : undefined}>{label}</a>)}
      </nav>
      <div className="overview-heading" id="overview">
        <div><span className="eyebrow">Financial overview</span><h2>Your money, at a glance</h2></div>
        <p>Current balances, upcoming commitments, and the month ahead.</p>
      </div>
      <Summary reloadKey={reloadKey + billsKey} />
      <div className="duo">
        <CashFlow reloadKey={reloadKey + billsKey} />
        <Bills reloadKey={reloadKey} onChange={() => setBillsKey((k) => k + 1)} />
      </div>
      <Spending reloadKey={reloadKey} />
      <Accounts reloadKey={reloadKey} />
      <Transactions reloadKey={reloadKey} />
      <Banks reloadKey={reloadKey} onRefreshed={() => setReloadKey((k) => k + 1)} />
      <Pay />
    </main>
  );
}
