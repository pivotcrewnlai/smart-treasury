import { useEffect, useState } from "react";
import { api } from "./api";
import { ConnectBank } from "./ConnectBank";

type Item = { id: string; institution_name: string; status: string };
type Spend = { category: string; total: number; n: number };

export function App() {
  const [items, setItems] = useState<Item[]>([]);
  const [spend, setSpend] = useState<Spend[]>([]);
  const load = () => {
    api<Item[]>("/items").then(setItems).catch(console.error);
    api<Spend[]>("/spending/summary?days=30").then(setSpend).catch(console.error);
  };
  useEffect(load, []);
  return (
    <main style={{ maxWidth: 720, margin: "2rem auto", fontFamily: "system-ui" }}>
      <h1>Smart Treasury</h1>
      <ConnectBank onDone={load} />
      {items.filter((i) => i.status === "needs_reauth").map((i) => (
        <p key={i.id}>{i.institution_name} needs attention: <ConnectBank itemId={i.id} onDone={load} /></p>
      ))}
      <h2>Where my money went (30 days)</h2>
      <table><tbody>{spend.map((s) => (
        <tr key={s.category}><td>{s.category}</td><td>${s.total.toFixed(2)}</td><td>{s.n} txns</td></tr>
      ))}</tbody></table>
    </main>
  );
}
