import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { ago, inFuture, moneyIn } from "./format";
import { Section } from "./Section";

type Item = { id: string; institution_name: string; provider: string; status: string; last_error_code: string | null; last_synced_at: string | null;
  consent_expires_at: string | null; next_background_at: string | null; rate_limited_until: string | null };
type Account = { id: string; item_id: string; name: string; mask: string | null; iso_currency: string | null; current_balance: number | null; current_balance_base?: number | null; available_balance: number | null; updated_at: string };
type Result = { item_id: string; bank: string; result: string; until?: string; code?: string };

const STALE_MS = 15 * 60_000; // opening the dashboard refreshes anything older than this

/** Connected banks with balances, when each account was last updated, and a Refresh button (fetches now; unattended syncs run on their own). */
export function Banks({ reloadKey, onRefreshed }: { reloadKey: number; onRefreshed: () => void }) {
  const [items, setItems] = useState<Item[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [net, setNet] = useState<{ currency: string; total: number } | null>(null);
  const baseCur = net?.currency ?? "EUR";
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [auto, setAuto] = useState(false);

  const load = useCallback(async () => {
    const [i, a, n] = await Promise.all([api<Item[]>("/items"), api<Account[]>("/accounts"), api<{ currency: string; total: number }>("/networth").catch(() => null)]);
    setItems(i); setAccounts(a); setNet(n); return i;
  }, []);
  useEffect(() => { load().catch(console.error); }, [load, reloadKey]);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []);

  const refresh = useCallback(async (itemId?: string) => {
    setBusy(true); setNote(null);
    try {
      const r = await api<{ results: Result[] }>("/refresh", { method: "POST", body: JSON.stringify({ itemId }) });
      const limited = r.results.find((x) => x.result === "rate_limited");
      const failed = r.results.find((x) => x.result === "failed");
      setNote(limited ? `${limited.bank} limits how often data can be fetched${limited.until ? `; next try possible in ${inFuture(limited.until)}` : ""}.`
        : failed ? `${failed.bank}: the update failed${failed.code ? ` (${failed.code})` : ""}.` : null);
      await load(); onRefreshed();
    } catch (e) { setNote(`Refresh failed: ${String((e as Error).message ?? e)}`); }
    finally { setBusy(false); }
  }, [load, onRefreshed]);

  // Opening the dashboard counts as "you are here": refresh connections that have gone stale (once per page load).
  useEffect(() => {
    if (auto || !items.length) return;
    setAuto(true);
    const stale = items.some((i) => i.provider === "enable_banking" && i.status !== "needs_reauth" && (!i.rate_limited_until || Date.parse(i.rate_limited_until) < Date.now())
      && (!i.last_synced_at || Date.now() - Date.parse(i.last_synced_at) > STALE_MS));
    if (stale) void refresh();
  }, [items, auto, refresh]);

  const eb = items.filter((i) => i.provider === "enable_banking");
  if (!items.length) return null;
  const problems = items.flatMap((it) => it.status === "needs_reauth" ? []
    : it.rate_limited_until && Date.parse(it.rate_limited_until) > now ? [`${it.institution_name}: bank limit reached, retry in ${inFuture(it.rate_limited_until, now)}`]
    : it.status === "error" ? [`${it.institution_name}: last update failed${it.last_error_code ? ` (${it.last_error_code})` : ""}`] : []);
  const alert = [...problems, ...(note ? [note] : [])].join(" · ");
  return (
    <Section id="banks" title="Your banks" alert={alert || null}
      summary={items.map((it) => `${it.institution_name} ${it.status === "needs_reauth" ? "needs reconnecting" : ago(it.last_synced_at, now)}`).join(" · ")}>
      <div className="row toolbar">
        {net && accounts.length > 0 && <span className="grow small muted">Net worth: <b>{moneyIn(net.total, net.currency)}</b> (each converted at today's ECB rate)</span>}
        {eb.length > 0 && <button className="seg" disabled={busy} onClick={() => refresh()}>{busy ? "Updating…" : "Refresh now"}</button>}
      </div>
      {items.map((it) => {
        const accs = accounts.filter((a) => a.item_id === it.id);
        return (
          <div key={it.id} className="bank">
            <div className="row"><b className="grow">{it.institution_name}</b>
              <span className="muted small">
                {it.status === "needs_reauth" ? "needs reconnecting"
                  : it.rate_limited_until && Date.parse(it.rate_limited_until) > now ? `bank limit reached, retry in ${inFuture(it.rate_limited_until, now)}`
                  : it.status === "error" ? `last update failed${it.last_error_code ? ` (${it.last_error_code})` : ""}`
                  : `updated ${ago(it.last_synced_at, now)}`}
              </span>
            </div>
            <ul className="list">
              {accs.map((a) => (
                <li key={a.id}><span className="grow">{a.name}{a.mask ? ` ···${a.mask}` : ""}</span>
                  {it.last_synced_at && Math.abs(Date.parse(it.last_synced_at) - Date.parse(a.updated_at)) > 120_000 && <span className="muted small">updated {ago(a.updated_at, now)}</span>}
                  {a.current_balance_base != null && a.iso_currency && a.iso_currency !== baseCur && <span className="muted small">≈ {moneyIn(a.current_balance_base, baseCur)}</span>}
                  <b>{a.current_balance === null ? "–" : moneyIn(a.current_balance, a.iso_currency)}</b></li>
              ))}
            </ul>
            {it.provider === "enable_banking" && it.next_background_at && <p className="small muted">Automatic update around {new Date(it.next_background_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} while this computer is on.</p>}
          </div>
        );
      })}
    </Section>
  );
}
