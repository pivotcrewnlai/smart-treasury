import { useEffect, useState } from "react";
import { api } from "./api";
import { money, moneyIn, shortDate } from "./format";

type Pt = { date: string; certain: number; realistic: number };
type Ev = { date: string; description: string; kind: "inflow" | "outflow"; amount: number };
type Fc = { startingCash: number; skippedAccounts: number; everydayPerDay: number; series: Pt[]; timeline: Ev[];
  lowestCertain: { date: string; amount: number }; lowestRealistic: { date: string; amount: number }; warnBelow: number };

const W = 720, H = 240, L = 56, R = 12, T = 14, B = 26;

/** Projected cash for the next 30 days: a solid line with only bills and income, a dashed one that also subtracts usual everyday spending. */
export function CashFlow({ reloadKey }: { reloadKey: number }) {
  const [fc, setFc] = useState<Fc | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api<Fc>("/forecast").then((d) => { setFc(d); setErr(null); }).catch((e) => setErr(String(e.message ?? e))); }, [reloadKey]);
  if (!fc) return err ? <section className="card"><p className="bad small">{err}</p></section> : <section className="card skel" style={{ minHeight: 320 }} aria-busy="true" aria-label="Loading cash flow" />;
  if (!fc.series.length) return null;

  const vals = fc.series.flatMap((p) => [p.certain, p.realistic]);
  let lo = Math.min(...vals, 0), hi = Math.max(...vals, 1);
  const pad = (hi - lo) * 0.08 || 1; lo -= pad; hi += pad;
  const x = (i: number) => L + (i / (fc.series.length - 1)) * (W - L - R);
  const y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const line = (k: "certain" | "realistic") => fc.series.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`).join(" ");
  const idx = new Map(fc.series.map((p, i) => [p.date, i]));
  const ticks = [lo + pad, (lo + hi) / 2, hi - pad];
  const low = fc.lowestRealistic;
  const warn = low.amount < fc.warnBelow;
  const li = idx.get(low.date) ?? 0;
  return (
    <section className="card cashflow">
      <div className="row"><h2 className="grow">Cash flow, next 30 days</h2></div>
      {warn && <div className="banner">Your cash could drop to {money(low.amount)} on {shortDate(low.date)} if you spend as usual.</div>}
      <div className="chartwrap">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Projected cash over the next 30 days">
          {ticks.map((v) => <g key={v}><line className="grid" x1={L} x2={W - R} y1={y(v)} y2={y(v)} /><text className="axis" x={L - 6} y={y(v) + 4} textAnchor="end">{money(v)}</text></g>)}
          {lo < 0 && hi > 0 && <line x1={L} x2={W - R} y1={y(0)} y2={y(0)} stroke="var(--bad)" strokeWidth="1" opacity=".5" />}
          {[0, 10, 20, 30].map((i) => fc.series[i] && <text key={i} className="axis" x={x(i)} y={H - 6} textAnchor={i === 0 ? "start" : i === 30 ? "end" : "middle"}>{shortDate(fc.series[i]!.date)}</text>)}
          <path d={line("realistic")} fill="none" stroke="var(--ink)" strokeWidth="2" strokeDasharray="5 4" opacity=".6" />
          <path d={line("certain")} fill="none" stroke="var(--accent)" strokeWidth="2.5" />
          {fc.timeline.map((e, k) => { const i = idx.get(e.date); return i === undefined ? null :
            <circle key={k} cx={x(i)} cy={y(fc.series[i]!.certain)} r="4" fill={e.kind === "inflow" ? "var(--good)" : "var(--bad)"} style={{ stroke: "var(--card)" }} strokeWidth="1.5">
              <title>{`${shortDate(e.date)}: ${e.kind === "inflow" ? "+" : "-"}${moneyIn(e.amount, "EUR")} ${e.description}`}</title></circle>; })}
          <circle cx={x(li)} cy={y(low.amount)} r="5" fill="none" stroke="var(--ink)" strokeWidth="2" />
          <text className="axis" x={Math.min(Math.max(x(li), L + 40), W - R - 40)} y={Math.max(T + 10, y(low.amount) - 10)} textAnchor="middle">{`Low ${money(low.amount)}`}</text>
        </svg>
      </div>
      <p className="legend">
        <span style={{ color: "var(--accent)" }}>━</span> Bills and income only · <span className="dash" /> Also usual everyday spending ({moneyIn(fc.everydayPerDay, "EUR")} a day)
        {" · "}<span style={{ color: "var(--bad)" }}>●</span> bill <span style={{ color: "var(--good)" }}>●</span> income
      </p>
      {fc.skippedAccounts > 0 && <p className="muted small">{fc.skippedAccounts} account(s) left out because no exchange rate was available.</p>}
    </section>
  );
}
