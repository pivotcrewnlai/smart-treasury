import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";
import { money, money2, moneyAuto, prettyCategory, shortDate } from "./format";
import { friendlyError, latestOnly, spendChange, TXN_LIMIT } from "./metrics";
import { Section } from "./Section";
import { Chips, EmptyState, ErrorCard, LoadingCard, MetricCard, sortBy, useChartWidth, useSort } from "./ui";

export type Overview = {
  days: number; spend: number; prior_spend: number; income: number; n: number;
  categories: { category: string; total: number; prior_total: number; n: number }[];
  daily: { date: string; total: number }[];
  merchants: { merchant: string; total: number; n: number }[];
  biggest: { id: string; posted_date: string; merchant: string; amount: number; category: string }[];
};
type Txn = { id: string; posted_date: string; name: string; merchant_name: string | null; amount: number; category: string; pending: boolean; is_transfer: boolean };

type CSort = "total" | "change" | "n" | "name";
type MSort = "total" | "n" | "name";
const RANGES = [7, 30, 90] as const;
// Categorical palette (validated for contrast on white); the tail is folded into "Other".
const COLORS = ["#2a6fdb", "#e0703a", "#1f9d8a", "#8a5cd0", "#c9a227", "#d04f7a", "#5b7083"];

export function Spending({ reloadKey }: { reloadKey: number }) {
  const [days, setDays] = useState<number>(30);
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const ms = useSort<MSort>("total", "desc");
  const latest = useRef(latestOnly()).current;

  useEffect(() => {
    setError(null);
    latest(api<Overview>(`/spending/overview?days=${days}`), setData, (e) => setError(String(e.message ?? e)));
  }, [days, reloadKey, latest]);
  useEffect(() => setPicked(null), [days]);

  if (error) return <ErrorCard id="spending" title="Spending" message={error} />;
  if (!data) return <LoadingCard id="spending" label="Loading spending" height={520} />;
  if (data.n === 0) return (
    <Section id="spending" title="Spending" defaultOpen summary={`No spending in the last ${data.days} days`}>
      <EmptyState title="No spending to review">Connect a bank or wait for the first sync. Purchases will appear here once they are available.</EmptyState>
    </Section>
  );

  const delta = spendChange(data.spend, data.prior_spend);
  const perDay = data.spend / data.days;
  const merchants = sortBy(data.merchants, ms.key, ms.dir, { total: (m) => m.total, n: (m) => m.n, name: (m) => m.merchant.toLowerCase() });
  return (
    <Section id="spending" title="Spending" defaultOpen
      summary={<>{moneyAuto(data.spend)} in {data.days} days{delta !== null && ` · ${delta >= 0 ? "▲" : "▼"} ${Math.abs(Math.round(delta * 100))}% vs before`}</>}>
      <div className="toolbar" role="group" aria-label="Time range">
        {RANGES.map((r) => (
          <button key={r} className={r === days ? "seg on" : "seg"} aria-pressed={r === days} onClick={() => setDays(r)}>{r} days</button>
        ))}
      </div>

      <div className="tiles three">
        <MetricCard label="Per day" value={moneyAuto(perDay)} sub={`${data.n} purchases`} />
        <MetricCard label="Income" value={moneyAuto(data.income)} sub="paychecks and deposits" valueTone="good" />
        <MetricCard label="Kept" value={moneyAuto(data.income - data.spend)} sub="income minus spending" valueTone={data.income - data.spend < 0 ? "bad" : "good"} />
      </div>

      <div className="block">
        <h3>Daily spending</h3>
        <Trend daily={data.daily} />
      </div>

      <div className="block">
        <h3>Where it went</h3>
        <Categories data={data} picked={picked} onPick={(c) => setPicked(picked === c ? null : c)} />
      </div>
      {picked && <CategoryTransactions category={picked} days={days} onClose={() => setPicked(null)} />}
      <Section id="spending-merchants" nested title="Top merchants and biggest purchases" summary={data.merchants[0] ? `${data.merchants[0].merchant} most` : undefined}>
        <div>
          <div className="row"><h3 className="grow">Top merchants</h3><Chips label="Sort merchants" value={ms.key} onChange={(k) => ms.set(k, k === "name" ? "asc" : "desc")}
            options={[{ v: "total", label: "Spend" }, { v: "n", label: "Visits" }, { v: "name", label: "Name" }]} /></div>
          <ul className="list">
            {merchants.map((m) => (
              <li key={m.merchant}><span className="grow">{m.merchant}</span><span className="muted">{m.n}×</span><b>{money(m.total)}</b></li>
            ))}
          </ul>
          <h3 className="sub">Biggest purchases</h3>
          <ul className="list">
            {data.biggest.map((b) => (
              <li key={b.id}><span className="muted date">{shortDate(b.posted_date)}</span><span className="grow">{b.merchant}</span><b>{money2(b.amount)}</b></li>
            ))}
          </ul>
        </div>
      </Section>
    </Section>
  );
}

/** Bar chart, one bar per day. Hover/focus a bar to read it; the x axis labels every few days. */
function Trend({ daily }: { daily: Overview["daily"] }) {
  const [hover, setHover] = useState<number | null>(null);
  const { ref: chartRef, width: W } = useChartWidth();
  const H = 180, PAD = { l: 64, r: 12, t: 12, b: 26 };
  const max = Math.max(...daily.map((d) => d.total), 1);
  const top = niceCeil(max);
  const bw = (W - PAD.l - PAD.r) / daily.length;
  const y = (v: number) => PAD.t + (H - PAD.t - PAD.b) * (1 - v / top);
  const tickCount = Math.min(8, Math.max(3, Math.floor(W / 70)));
  const every = Math.ceil(daily.length / tickCount);
  const avg = daily.reduce((a, d) => a + d.total, 0) / daily.length;
  return (
    <div className="chartwrap" ref={chartRef}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Daily spending bar chart" onMouseLeave={() => setHover(null)}>
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(top * f)} y2={y(top * f)} className="grid" />
            <text x={PAD.l - 6} y={y(top * f) + 4} textAnchor="end" className="axis">{money(top * f)}</text>
          </g>
        ))}
        {daily.map((d, i) => (
          <g key={d.date}>
            <rect x={PAD.l + i * bw + 1} y={y(d.total)} width={Math.max(bw - 2, 1)} height={Math.max(y(0) - y(d.total), 0)} rx={2}
              className={hover === i ? "bar on" : "bar"} tabIndex={0} aria-label={`${shortDate(d.date)}: ${money2(d.total)}`}
              onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} />
            {i % every === 0 && <text x={PAD.l + i * bw + bw / 2} y={H - 6} textAnchor="middle" className="axis">{shortDate(d.date)}</text>}
          </g>
        ))}
        <line x1={PAD.l} x2={W - PAD.r} y1={y(avg)} y2={y(avg)} className="avg" />
      </svg>
      <div className="legend">
        {hover !== null
          ? <><b>{shortDate(daily[hover].date)}</b> {money2(daily[hover].total)}</>
          : <><span className="dash" /> daily average {moneyAuto(avg)}</>}
      </div>
    </div>
  );
}
const niceCeil = (v: number) => { const p = 10 ** Math.floor(Math.log10(v)); return Math.ceil(v / p / 2) * p * 2; };

function Categories({ data, picked, onPick }: { data: Overview; picked: string | null; onPick: (c: string) => void }) {
  const sort = useSort<CSort>("total", "desc");
  const rows = useMemo(() => {
    const head = data.categories.slice(0, 6).map((c, i) => ({ ...c, color: COLORS[i] })); // colours follow the spend ranking, whatever the sort
    const chg = (c: { total: number; prior_total: number }) => (c.prior_total >= 20 ? (c.total - c.prior_total) / c.prior_total : null);
    return sortBy(head, sort.key, sort.dir, { total: (c) => c.total, change: chg, n: (c) => c.n, name: (c) => prettyCategory(c.category).toLowerCase() });
  }, [data, sort.key, sort.dir]);
  const rest = data.categories.slice(6);
  const restTotal = rest.reduce((a, c) => a + c.total, 0);
  return (
    <>
    <div className="controls tight"><Chips label="Sort categories" value={sort.key} onChange={(k) => sort.set(k, k === "name" ? "asc" : "desc")}
      options={[{ v: "total", label: "Spend" }, { v: "change", label: "Change" }, { v: "n", label: "Purchases" }, { v: "name", label: "Name" }]} /></div>
    <ul className="list cats">
      {rows.map((c) => {
        const chg = c.prior_total >= 20 ? (c.total - c.prior_total) / c.prior_total : null;
        return (
          <li key={c.category}>
            <button className={picked === c.category ? "cat on" : "cat"} onClick={() => onPick(c.category)} aria-pressed={picked === c.category}>
              <span className="row">
                <span className="swatch" style={{ background: c.color }} />
                <span className="grow">{prettyCategory(c.category)}</span><span className="muted small">{c.n}×</span>
                {chg !== null && Math.abs(chg) >= 0.15 && Math.abs(chg) <= 4 && <span className={chg > 0 ? "chg bad" : "chg good"}>{chg > 0 ? "▲" : "▼"} {Math.abs(Math.round(chg * 100))}%</span>}
                <span className="muted">{Math.round((c.total / data.spend) * 100)}%</span>
                <b>{money(c.total)}</b>
              </span>
              <span className="track"><span className="fill" style={{ width: `${(c.total / data.spend) * 100}%`, background: c.color }} /></span>
            </button>
          </li>
        );
      })}
      {rest.length > 0 && (
        <li><span className="row static"><span className="swatch" style={{ background: COLORS[6] }} /><span className="grow">{rest.length} smaller categories</span>
          <span className="muted">{Math.round((restTotal / data.spend) * 100)}%</span><b>{money(restTotal)}</b></span></li>
      )}
    </ul>
    </>
  );
}

function CategoryTransactions({ category, days, onClose }: { category: string; days: number; onClose: () => void }) {
  const [rows, setRows] = useState<Txn[] | null>(null);
  const latest = useRef(latestOnly()).current;
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setRows(null); setErr(null);
    latest(api<Txn[]>(`/transactions?category=${encodeURIComponent(category)}&days=${days}&limit=${TXN_LIMIT}`), (r) => setRows(r.filter((t) => !t.is_transfer && t.amount > 0)), (e) => setErr(friendlyError(String(e.message ?? e))));
  }, [category, days, latest]);
  return (
    <div className="block">
      <div className="row"><h3 className="grow">{prettyCategory(category)} · last {days} days</h3><button className="seg" onClick={onClose}>Close</button></div>
      {err ? <p className="bad small">{err}</p> : !rows ? <p className="muted">Loading…</p> : (
        <ul className="list">
          {rows.map((t) => (
            <li key={t.id}><span className="muted date">{shortDate(t.posted_date)}</span><span className="grow">{t.merchant_name ?? t.name}{t.pending && <i className="muted"> pending</i>}</span><b>{money2(t.amount)}</b></li>
          ))}
        </ul>
      )}
    </div>
  );
}
