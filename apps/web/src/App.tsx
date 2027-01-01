import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { ConnectBank, useEbCallback, type BankItem } from "./ConnectBank";
import { Banks } from "./Banks";
import { Bills } from "./Bills";
import { CashFlow } from "./CashFlow";
import { Spending } from "./Spending";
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
        <ConnectBank onDone={load} />
      </header>
      {ebStatus && <div className="banner">{ebStatus}</div>}
      {items.filter((i) => i.status === "needs_reauth").map((i) => (
        <div className="banner" key={i.id}>{i.institution_name} needs you to approve access again. <ConnectBank item={i} onDone={load} /></div>
      ))}
      <Banks reloadKey={reloadKey} onRefreshed={() => setReloadKey((k) => k + 1)} />
      <Bills reloadKey={reloadKey} onChange={() => setBillsKey((k) => k + 1)} />
      <CashFlow reloadKey={reloadKey + billsKey} />
      <Spending reloadKey={reloadKey} />
    </main>
  );
}
