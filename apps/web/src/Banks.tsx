import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import { api } from "./api";
import { ago, inFuture, moneyAuto } from "./format";
import { refreshChanged } from "./metrics";
import { Section } from "./Section";
import { ErrorCard } from "./ui";

type Item = { id: string; institution_name: string; provider: string; status: string; last_error_code: string | null; last_synced_at: string | null;
  consent_expires_at: string | null; next_background_at: string | null; rate_limited_until: string | null };
type Account = { id: string; item_id: string; type: string | null; iso_currency: string | null; current_balance: number | null; current_balance_base: number | null };
type Result = { item_id: string; bank: string; result: string; until?: string; code?: string };
type BankGroup = { key: string; name: string; items: Item[]; accounts: Account[]; balance: number | null; assets: number; missingRates: number };

const STALE_MS = 15 * 60_000;
const COLORS = ["#2a6fdb", "#1f9d8a", "#8a5cd0", "#e0703a", "#c9a227", "#d04f7a"];
const isDebt = (a: Account) => a.type === "credit" || a.type === "loan";

/** Consolidated balances and connection health by institution. Individual accounts live in the Accounts section. */
export function Banks({ reloadKey, onRefreshed }: { reloadKey: number; onRefreshed: () => void }) {
  const [items, setItems] = useState<Item[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [net, setNet] = useState<{ currency: string; total: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [auto, setAuto] = useState(false);

  const load = useCallback(async () => {
    const [i, a, n] = await Promise.all([api<Item[]>("/items"), api<Account[]>("/accounts"), api<{ currency: string; total: number }>("/networth").catch(() => null)]);
    setItems(i); setAccounts(a); setNet(n); setErr(null); return i;
  }, []);
  useEffect(() => { load().catch((e) => setErr(String(e.message ?? e))); }, [load, reloadKey]);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []);

  const refresh = useCallback(async (automatic = false) => {
    setBusy(true); setNote(null);
    try {
      const r = await api<{ results: Result[] }>("/refresh", { method: "POST", body: JSON.stringify({}) });
      const limited = r.results.find((x) => x.result === "rate_limited");
      const failed = r.results.find((x) => x.result === "failed");
      setNote(limited ? `${limited.bank} limits how often data can be fetched${limited.until ? `; next try possible in ${inFuture(limited.until)}` : ""}.`
        : failed ? `${failed.bank}: the update failed${failed.code ? ` (${failed.code})` : ""}.` : "Balances and connection status are up to date.");
      if (!automatic || refreshChanged(r.results)) onRefreshed(); // reloads every card, this one included
    } catch (e) { setNote(`Refresh failed: ${String((e as Error).message ?? e)}`); }
    finally { setBusy(false); }
  }, [onRefreshed]);

  useEffect(() => {
    if (auto || !items.length) return;
    setAuto(true);
    const stale = items.some((i) => i.provider === "enable_banking" && i.status !== "needs_reauth" && (!i.rate_limited_until || Date.parse(i.rate_limited_until) < Date.now())
      && (!i.last_synced_at || Date.now() - Date.parse(i.last_synced_at) > STALE_MS));
    if (stale) void refresh(true);
  }, [items, auto, refresh]);

  const groups = useMemo(() => {
    const byName = new Map<string, BankGroup>();
    for (const item of items) {
      const key = item.institution_name.trim().toLocaleLowerCase();
      const group = byName.get(key) ?? { key, name: item.institution_name, items: [], accounts: [], balance: null, assets: 0, missingRates: 0 };
      group.items.push(item); byName.set(key, group);
    }
    for (const account of accounts) {
      const item = items.find((i) => i.id === account.item_id);
      if (!item) continue;
      const group = byName.get(item.institution_name.trim().toLocaleLowerCase());
      if (!group) continue;
      group.accounts.push(account);
      const value = account.current_balance_base;
      if (value === null) { if (account.current_balance !== null) group.missingRates++; continue; }
      const signed = isDebt(account) ? -Math.abs(value) : value;
      group.balance = (group.balance ?? 0) + signed;
      if (!isDebt(account)) group.assets += Math.max(0, value);
    }
    return [...byName.values()].sort((a, b) => (b.balance ?? -Infinity) - (a.balance ?? -Infinity) || a.name.localeCompare(b.name));
  }, [items, accounts]);

  if (!items.length) return err ? <ErrorCard id="banks" title="Bank overview" message={err} /> : null;
  const baseCur = net?.currency ?? "EUR";
  const totalAssets = groups.reduce((sum, group) => sum + group.assets, 0);
  const missingRates = groups.reduce((sum, group) => sum + group.missingRates, 0);
  const latestSync = groups.flatMap((g) => g.items.map((i) => i.last_synced_at)).filter((d): d is string => !!d)
    .reduce<string | null>((latest, d) => !latest || Date.parse(d) > Date.parse(latest) ? d : latest, null);
  const health = groups.map((group) => connectionState(group.items, now));
  const healthy = health.filter((h) => h.tone === "good").length;
  const problems = [...new Set(items.flatMap((it) => it.status === "needs_reauth" ? []
    : it.rate_limited_until && Date.parse(it.rate_limited_until) > now ? [`${it.institution_name}: bank limit reached, retry in ${inFuture(it.rate_limited_until, now)}`]
    : it.status === "error" ? [`${it.institution_name}: last update failed${it.last_error_code ? ` (${it.last_error_code})` : ""}`] : []))];
  const alert = [...problems, ...(note ? [note] : [])].join(" · ");
  const hasAuto = items.some((i) => i.provider === "enable_banking" && i.next_background_at);
  return (
    <Section id="banks" title="Bank overview" alert={alert || null}
      summary={`${groups.length} institution${groups.length === 1 ? "" : "s"} · ${accounts.length} account${accounts.length === 1 ? "" : "s"} · ${healthy === groups.length ? "all connections healthy" : `${healthy} of ${groups.length} healthy`}`}>
      <div className="bank-summary">
        <div className="bank-worth">
          <span className="bank-eyebrow">Consolidated net worth</span>
          <strong>{net ? moneyAuto(net.total) : "–"}</strong>
          <span className="muted small">Across {accounts.length} account{accounts.length === 1 ? "" : "s"} · {baseCur}</span>
        </div>
        <div className="bank-metrics">
          <div><span>Institutions</span><b>{groups.length}</b></div>
          <div><span>Connections healthy</span><b>{healthy}<span className="bank-metric-total"> / {groups.length}</span></b></div>
          <div><span>Latest update</span><b>{ago(latestSync, now)}</b></div>
        </div>
        <button className="seg bank-refresh" aria-disabled={busy} onClick={() => { if (!busy) void refresh(); }}>{busy ? "Updating…" : "Refresh balances"}</button>
      </div>

      {totalAssets > 0 && <div className="bank-breakdown">
        <div className="row"><h3 className="grow">Assets by institution</h3><span className="muted small">Share of converted assets</span></div>
        <div className="bank-distribution" aria-hidden="true">
          {groups.map((group, index) => {
            const share = group.assets / totalAssets;
            return share > 0 ? <span key={group.key} style={{ width: `${share * 100}%`, "--bank-color": COLORS[index % COLORS.length] } as CSSProperties} /> : null;
          })}
        </div>
      </div>}

      <ul className="bank-institutions" aria-label="Balances and connection status by institution">
        {groups.map((group, index) => {
          const state = connectionState(group.items, now);
          const lastSync = group.items.map((i) => i.last_synced_at).filter((d): d is string => !!d)
            .reduce<string | null>((latest, d) => !latest || Date.parse(d) > Date.parse(latest) ? d : latest, null);
          const currencies = [...new Set(group.accounts.map((a) => a.iso_currency).filter((c): c is string => !!c))].sort();
          const currencyLabel = currencies.length > 2 ? `${currencies.slice(0, 2).join(" · ")} +${currencies.length - 2}` : currencies.join(" · ");
          const share = totalAssets > 0 ? group.assets / totalAssets : 0;
          return (
            <li key={group.key} className="bank-institution" style={{ "--bank-color": COLORS[index % COLORS.length] } as CSSProperties}>
              <div className="bank-identity">
                <span className="bank-mark" aria-hidden="true">{initials(group.name)}</span>
                <div><b>{group.name}</b><span className="muted small">{group.accounts.length} account{group.accounts.length === 1 ? "" : "s"}{currencyLabel ? ` · ${currencyLabel}` : ""}</span></div>
              </div>
              <div className="bank-position">
                <strong>{group.balance === null ? "–" : moneyAuto(group.balance)}</strong>
                <span className="muted small">Net position{group.missingRates ? ` · ${group.missingRates} without a rate` : ""}</span>
              </div>
              <div className="bank-share">
                <div className="row small"><span className="muted">Asset share</span><b>{Math.round(share * 100)}%</b></div>
                <span className="bank-share-track"><span style={{ width: `${share * 100}%` }} /></span>
              </div>
              <div className="bank-connection">
                <span className={`bank-status ${state.tone}`}><span aria-hidden="true" />{state.label}</span>
                <span className="muted small">{state.detail ?? `Updated ${ago(lastSync, now)}`}</span>
              </div>
            </li>
          );
        })}
      </ul>
      <div className="bank-footer">
        <a href="#accounts">Review individual accounts <span aria-hidden="true">→</span></a>
        <span className="muted small">{missingRates ? `${missingRates} balance${missingRates === 1 ? "" : "s"} could not be converted. ` : `Converted to ${baseCur} using the latest available exchange rates.`}{hasAuto ? " Automatic updates run while this computer is on." : ""}</span>
      </div>
    </Section>
  );
}

function initials(name: string) {
  return name.trim().split(/\s+/).slice(0, 2).map((word) => word[0]).join("").toUpperCase();
}

function connectionState(items: Item[], now: number): { label: string; detail?: string; tone: "good" | "bad" | "warn" } {
  if (items.some((i) => i.status === "needs_reauth")) return { label: "Action needed", detail: "Reconnect this institution", tone: "bad" };
  if (items.some((i) => i.status === "error")) return { label: "Update failed", detail: "See the message above", tone: "bad" };
  const limited = items.find((i) => i.rate_limited_until && Date.parse(i.rate_limited_until) > now);
  if (limited?.rate_limited_until) return { label: "Bank limit", detail: `Retry in ${inFuture(limited.rate_limited_until, now)}`, tone: "warn" };
  return { label: "Connected", tone: "good" };
}
