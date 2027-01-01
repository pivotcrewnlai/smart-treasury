import { useEffect, useState } from "react";
import { api } from "./api";
import { ConnectBank } from "./ConnectBank";
import { Spending } from "./Spending";
import "./styles.css";

type Item = { id: string; institution_name: string; status: string; last_synced_at: string | null };

export function App() {
  const [items, setItems] = useState<Item[]>([]);
  const [reloadKey, setReloadKey] = useState(0);
  const load = () => {
    api<Item[]>("/items").then(setItems).catch(console.error);
    setReloadKey((k) => k + 1);
  };
  useEffect(load, []);
  return (
    <main>
      <header>
        <h1>Smart Treasury</h1>
        <ConnectBank onDone={load} />
      </header>
      {items.filter((i) => i.status === "needs_reauth").map((i) => (
        <div className="banner" key={i.id}>{i.institution_name} needs you to sign in again. <ConnectBank itemId={i.id} onDone={load} /></div>
      ))}
      <Spending reloadKey={reloadKey} />
    </main>
  );
}
