import { useEffect, useState } from "react";
import { api } from "./api";
import { ago } from "./format";
import { currentAlerts, type Alert } from "./metrics";

const SHOWN = 3;

/** What needs attention now: low balances, price increases and unusual transactions found at the last sync. Nothing is shown when all is well. */
export function Alerts({ reloadKey }: { reloadKey: number }) {
  const [rows, setRows] = useState<Alert[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  useEffect(() => {
    api<Alert[]>("/alerts").then((r) => { setRows(r); setErr(null); }).catch(() => setErr("Alerts could not be loaded."));
  }, [reloadKey]);
  const dismiss = async (id: string) => {
    try {
      await api(`/alerts/${id}/read`, { method: "POST" });
      setRows((r) => r.map((a) => (a.id === id ? { ...a, read_at: new Date().toISOString() } : a))); setErr(null);
    } catch { setErr("That alert could not be dismissed. Try again."); }
  };
  const list = currentAlerts(rows, Date.now());
  if (!list.length && !err) return null;
  return (
    <section className="card alerts" aria-label="Needs attention">
      {err && <p className="bad small">{err}</p>}
      {list.length > 0 && <ul className="list">
        {(all ? list : list.slice(0, SHOWN)).map((a) => (
          <li key={a.id}>
            <span className={`alert-dot ${a.severity === "warning" ? "bad" : "muted"}`} aria-hidden="true" />
            <span className="alert-text"><b>{a.title}</b> <span className="muted small">{ago(a.created_at)}</span>{a.body && <span className="small">{a.body}</span>}</span>
            <button className="seg" aria-label={`Dismiss: ${a.title}`} onClick={() => void dismiss(a.id)}>Dismiss</button>
          </li>
        ))}
      </ul>}
      {list.length > SHOWN && <button className="seg" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show ${list.length - SHOWN} more`}</button>}
    </section>
  );
}
