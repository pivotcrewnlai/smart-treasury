import { useCallback, useEffect, useState } from "react";
import { ThemeToggle } from "./Theme";
import { api } from "./api";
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

export function App() {
  const [items, setItems] = useState<Item[]>([]);
  const [reloadKey, setReloadKey] = useState(0);
  const [billsKey, setBillsKey] = useState(0); // bumps when a bill is edited so the cash-flow chart redraws
  const load = useCallback(() => {
    api<Item[]>("/items").then(setItems).catch(console.error);
    setReloadKey((k) => k + 1);
  }, []);
  useEffect(load, [load]);
  const ebStatus = useEbCallback(load);
  return (
    <main>
      <header>
        <h1>Smart Treasury</h1>
        <ThemeToggle />
        <ConnectBank onDone={load} />
      </header>
      {ebStatus && <div className="banner">{ebStatus}</div>}
      {items.filter((i) => i.status === "needs_reauth").map((i) => (
        <div className="banner" key={i.id}><span className="grow">{i.institution_name} needs you to approve access again.</span><ConnectBank item={i} onDone={load} /></div>
      ))}
      {items.filter((i) => i.status !== "needs_reauth" && i.consent_expires_at && Date.parse(i.consent_expires_at) - Date.now() < 14 * 86_400_000).map((i) => {
        const d = Math.max(0, Math.floor((Date.parse(i.consent_expires_at!) - Date.now()) / 86_400_000));
        return <div className="banner" key={`c${i.id}`}><span className="grow">{i.institution_name} access ends in {d} day{d === 1 ? "" : "s"}. Reconnect before then so updates keep coming.</span><ConnectBank item={i} onDone={load} /></div>;
      })}
      <nav className="subnav" aria-label="Sections">
        <a href="#overview">Overview</a><a href="#accounts">Accounts</a><a href="#cashflow">Cash flow</a><a href="#bills">Bills</a><a href="#spending">Spending</a><a href="#transactions">Transactions</a><a href="#pay">Payments</a><a href="#banks">Banks</a>
      </nav>
      <Summary reloadKey={reloadKey + billsKey} />
      <Accounts reloadKey={reloadKey} />
      <div className="duo">
        <CashFlow reloadKey={reloadKey + billsKey} />
        <Bills reloadKey={reloadKey} onChange={() => setBillsKey((k) => k + 1)} />
      </div>
      <Spending reloadKey={reloadKey} />
      <Transactions reloadKey={reloadKey} />
      <Pay />
      <Banks reloadKey={reloadKey} onRefreshed={() => setReloadKey((k) => k + 1)} />
    </main>
  );
}
