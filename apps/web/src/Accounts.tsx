import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { api } from "./api";
import { ago, moneyAuto, moneyIn } from "./format";
import { bankColors, bankKey } from "./metrics";
import { Section } from "./Section";
import { Chips, ErrorCard, ShareBar, sortBy, useSort } from "./ui";

type Item = { id: string; institution_name: string; status: string };
type Account = { id: string; item_id: string; name: string; mask: string | null; type: string | null; subtype: string | null; iso_currency: string | null;
  current_balance: number | null; current_balance_base: number | null; available_balance: number | null; updated_at: string };
type Net = { currency: string; total: number };
type SortKey = "balance" | "name" | "bank" | "updated";
type Kind = "all" | "money" | "debt";

const isDebt = (a: Account) => a.type === "credit" || a.type === "loan";
const KIND_LABEL = (a: Account) => (a.subtype ?? a.type ?? "account").replace(/_/g, " ");

/** Every account as a card: balance, what share of your money it is, and how fresh the number is. Sort and filter above. */
export function Accounts({ reloadKey }: { reloadKey: number }) {
  const [items, setItems] = useState<Item[]>([]);
  const [accs, setAccs] = useState<Account[] | null>(null);
  const [net, setNet] = useState<Net | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [kind, setKind] = useState<Kind>("all");
  const [bank, setBank] = useState("all");
  const sort = useSort<SortKey>("balance", "desc");
  const [now] = useState(Date.now());
  useEffect(() => {
    Promise.all([api<Item[]>("/items"), api<Account[]>("/accounts"), api<Net>("/networth").catch(() => null)])
      .then(([i, a, n]) => { setItems(i); setAccs(a); setNet(n); setErr(null); }).catch((e) => setErr(String(e.message ?? e)));
  }, [reloadKey]);

  const cur = net?.currency ?? "EUR";
  const bankName = (id: string) => items.find((i) => i.id === id)?.institution_name ?? "Bank";
  const base = (a: Account) => (a.current_balance_base ?? (a.iso_currency === cur ? a.current_balance : null));
  const rows = useMemo(() => {
    const list = (accs ?? []).filter((a) => (kind === "all" || (kind === "debt") === isDebt(a)) && (bank === "all" || a.item_id === bank));
    return sortBy(list, sort.key, sort.dir, {
      balance: (a) => { const v = base(a); return v === null ? null : isDebt(a) ? -Math.abs(v) : v; },
      name: (a) => a.name.toLowerCase(), bank: (a) => bankName(a.item_id).toLowerCase(), updated: (a) => Date.parse(a.updated_at),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accs, items, kind, bank, sort.key, sort.dir, cur]);

  if (!accs && err) return <ErrorCard id="accounts" title="Accounts" message={err} />;
  if (!accs) return <section className="card skel" style={{ minHeight: 200 }} aria-busy="true" aria-label="Loading accounts" />;
  if (!accs.length) return null;
  const assets = accs.filter((a) => !isDebt(a)).reduce((s, a) => s + Math.max(base(a) ?? 0, 0), 0);
  const debts = accs.filter(isDebt).reduce((s, a) => s + Math.abs(base(a) ?? 0), 0);
  const oldest = Math.min(...accs.map((a) => Date.parse(a.updated_at)));
  const hasDebt = accs.some(isDebt);
  const banks = items.filter((i) => accs.some((a) => a.item_id === i.id));
  const colors = bankColors(items.map((i) => i.institution_name));
  const color = (a: Account) => colors.get(bankKey(bankName(a.item_id))) ?? "var(--muted)";
  const value = (a: Account) => (isDebt(a) ? 0 : Math.max(base(a) ?? 0, 0));
  // Banks in colour order, and each bank's accounts from large to small.
  const shares = [...colors].map(([key, c]) => { const own = accs.filter((a) => bankKey(bankName(a.item_id)) === key).sort((a, b) => value(b) - value(a));
    return { key, color: c, name: own[0] ? bankName(own[0].item_id) : key, own, total: own.reduce((s, a) => s + value(a), 0) }; }).filter((b) => b.total > 0);
  const currencies = new Set(accs.map((a) => a.iso_currency).filter(Boolean)).size;
  return (
    <Section id="accounts" title="Accounts"
      summary={<>{accs.length} accounts at {banks.length} bank{banks.length === 1 ? "" : "s"}{net ? ` · ${moneyAuto(net.total)} net` : ""} · oldest update {ago(new Date(oldest).toISOString(), now)}</>}>
      <div className="stats">
        <div><span className="muted small">Assets</span><b>{moneyAuto(assets)}</b></div>
        {hasDebt && <div><span className="muted small">Debts</span><b className="bad">{moneyAuto(debts)}</b></div>}
        <div><span className="muted small">Accounts</span><b>{accs.length}</b></div>
        <div><span className="muted small">Currencies</span><b>{currencies}</b></div>
      </div>
      {assets > 0 && accs.length > 1 && <div className="acc-split">
        <ShareBar label="Assets by account" parts={shares.flatMap((b) => b.own.map((a) => ({ key: a.id, name: `${b.name} ${a.name}`, value: value(a), color: b.color })))} />
        <div className="chart-legend">{shares.map((b) => <span key={b.key}><i className="swatch" style={{ background: b.color }} />{b.name} {Math.round((b.total / assets) * 100)}%</span>)}</div>
      </div>}
      <div className="controls">
        {hasDebt && <Chips label="Show" value={kind} onChange={setKind} options={[{ v: "all", label: "All", n: accs.length }, { v: "money", label: "Money", n: accs.filter((a) => !isDebt(a)).length }, { v: "debt", label: "Debts", n: accs.filter(isDebt).length }]} />}
        {banks.length > 1 && <label className="field"><span className="muted small">Bank</span>
          <select value={bank} onChange={(e) => setBank(e.target.value)}><option value="all">All banks</option>{banks.map((b) => <option key={b.id} value={b.id}>{b.institution_name}</option>)}</select></label>}
        <label className="field"><span className="muted small">Sort by</span>
          <select value={`${sort.key}:${sort.dir}`} onChange={(e) => { const [k, d] = e.target.value.split(":"); sort.set(k as SortKey, d as "asc" | "desc"); }}>
            <option value="balance:desc">Balance, high to low</option><option value="balance:asc">Balance, low to high</option>
            <option value="name:asc">Name, A to Z</option><option value="bank:asc">Bank, A to Z</option><option value="updated:asc">Least recently updated</option><option value="updated:desc">Most recently updated</option>
          </select></label>
      </div>
      {rows.length === 0 ? <p className="muted small">No accounts match this filter.</p> :
        <div className="acc-grid">
          {rows.map((a) => {
            const b = base(a), share = b !== null && assets > 0 && !isDebt(a) ? Math.max(0, b) / assets : null;
            const stale = now - Date.parse(a.updated_at) > 2 * 86_400_000;
            const foreign = a.iso_currency && a.iso_currency !== cur;
            return (
              <article className="acc" key={a.id} style={{ "--bank-color": color(a) } as CSSProperties} aria-label={`${bankName(a.item_id)} ${a.name}`}>
                <div className="acc-top"><span className="acc-bank">{bankName(a.item_id)}</span><span className="chip plain">{KIND_LABEL(a)}</span></div>
                <div className="acc-name">{a.name}{a.mask ? <span className="muted"> ···{a.mask}</span> : null}</div>
                <div className={`acc-bal${isDebt(a) ? " bad" : ""}`}>{a.current_balance === null ? "–" : moneyIn(a.current_balance, a.iso_currency)}</div>
                <div className="muted small acc-sub">
                  {foreign && b !== null ? `≈ ${moneyIn(b, cur)}` : a.available_balance !== null && a.available_balance !== a.current_balance ? `${moneyIn(a.available_balance, a.iso_currency)} available` : " "}
                </div>
                {share !== null && <div className="acc-share" title={`${Math.round(share * 100)}% of your assets`}><span style={{ width: `${share > 0 ? Math.max(share * 100, 1) : 0}%` }} /></div>}
                <div className="acc-foot small"><span className="muted">{share !== null ? `${Math.round(share * 100)}% of assets` : isDebt(a) ? "owed" : ""}</span><span className={stale ? "bad" : "muted"}>updated {ago(a.updated_at, now)}</span></div>
              </article>
            );
          })}
        </div>}
    </Section>
  );
}
