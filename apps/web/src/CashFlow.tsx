import { useEffect, useState } from "react";
import { api } from "./api";
import { money, moneyIn, shortDate } from "./format";
import { friendlyError } from "./metrics";
import { Section } from "./Section";
import { ErrorCard, LoadingCard, useChartWidth } from "./ui";

type Pt = { date: string; certain: number; realistic: number };
type Ev = { date: string; description: string; kind: "inflow" | "outflow"; amount: number };
type Fc = { startingCash: number; skippedAccounts: number; everydayPerDay: number; series: Pt[]; timeline: Ev[];
  lowestCertain: { date: string; amount: number }; lowestRealistic: { date: string; amount: number }; warnBelow: number };

const H = 240, L = 68, R = 16, T = 18, B = 30;

/** Projected cash for the next 30 days: a solid line with only bills and income, a dashed one that also subtracts usual everyday spending. */
export function CashFlow({ reloadKey }: { reloadKey: number }) {
  const [fc, setFc] = useState<Fc | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const { ref: chartRef, width: W } = useChartWidth();
  useEffect(() => { api<Fc>("/forecast").then((d) => { setFc(d); setErr(null); }).catch((e) => setErr(String(e.message ?? e))); }, [reloadKey]);
  if (!fc) return err ? <ErrorCard id="cashflow" title="Cash flow" message={err} /> : <LoadingCard id="cashflow" label="Loading cash flow" height={360} />;
  if (!fc.series.length) return null;

  const vals = fc.series.flatMap((p) => [p.certain, p.realistic]);
  let lo = Math.min(...vals, 0), hi = Math.max(...vals, 1);
  const pad = (hi - lo) * 0.08 || 1; lo -= pad; hi += pad;
  const x = (i: number) => L + (i / (fc.series.length - 1)) * (W - L - R);
  const y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const line = (k: "certain" | "realistic") => fc.series.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`).join(" ");
  // Bills and income move money on a single day, so the solid line steps instead of sloping.
  const step = fc.series.map((p, i) => i ? `H${x(i).toFixed(1)}V${y(p.certain).toFixed(1)}` : `M${x(0).toFixed(1)},${y(p.certain).toFixed(1)}`).join("");
  const area = `${step}V${(H - B).toFixed(1)}H${x(0).toFixed(1)}Z`;
  const big = [...fc.timeline].sort((p, q) => q.amount - p.amount).slice(0, 1);
  const idx = new Map(fc.series.map((p, i) => [p.date, i]));
  const ticks = [lo + pad, (lo + hi) / 2, hi - pad];
  const low = fc.lowestRealistic;
  const warn = low.amount < fc.warnBelow;
  const li = idx.get(low.date) ?? 0;
  return (
    <Section id="cashflow" title="Cash flow, next 30 days" defaultOpen
      summary={<>lowest {money(low.amount)} on {shortDate(low.date)}</>}
      alert={warn ? `Your cash could drop to ${money(low.amount)} on ${shortDate(low.date)} if you spend as usual.` : null}>
      <div className="chartwrap" ref={chartRef}>
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Projected cash over the next 30 days">
          {ticks.map((v) => <g key={v}><line className="grid" x1={L} x2={W - R} y1={y(v)} y2={y(v)} /><text className="axis" x={L - 6} y={y(v) + 4} textAnchor="end">{money(v)}</text></g>)}
          {lo < 0 && hi > 0 && <line x1={L} x2={W - R} y1={y(0)} y2={y(0)} stroke="var(--bad)" strokeWidth="1" opacity=".5" />}
          {[0, 10, 20, 30].map((i) => fc.series[i] && <text key={i} className="axis" x={x(i)} y={H - 6} textAnchor={i === 0 ? "start" : i === 30 ? "end" : "middle"}>{shortDate(fc.series[i]!.date)}</text>)}
          <path d={line("realistic")} fill="none" stroke="var(--ink)" strokeWidth="2" strokeDasharray="5 4" opacity=".6" />
          <path d={area} fill="var(--accent)" opacity=".1" />
          <path d={step} fill="none" stroke="var(--accent)" strokeWidth="2.5" strokeLinejoin="round" />
          {fc.timeline.map((e, k) => { const i = idx.get(e.date); return i === undefined ? null :
            e.kind === "inflow"
              ? <circle key={k} cx={x(i)} cy={y(fc.series[i]!.certain)} r="4.5" fill="var(--good)" style={{ stroke: "var(--card)" }} strokeWidth="1.5" />
              : <rect key={k} x={x(i) - 4} y={y(fc.series[i]!.certain) - 4} width="8" height="8" transform={`rotate(45 ${x(i)} ${y(fc.series[i]!.certain)})`} fill="var(--bad)" style={{ stroke: "var(--card)" }} strokeWidth="1.5" />; })}
          <circle cx={x(li)} cy={y(low.amount)} r="5" fill="none" stroke="var(--ink)" strokeWidth="2" />
          <text className="axis strong" x={Math.min(Math.max(x(li), L + 40), W - R - 40)} y={Math.max(T + 12, y(low.amount) - 14)} textAnchor="middle">{`Low ${money(low.amount)}`}</text>
          {big.map((e, k) => { const i = idx.get(e.date); if (i === undefined) return null; return <text key={`l${k}`} className="axis strong" x={Math.min(Math.max(x(i), L + 50), W - R - 50)} y={Math.max(T + 10, y(fc.series[i]!.certain) - 12)} textAnchor="middle">{`${e.description} ${e.kind === "inflow" ? "+" : "−"}${money(e.amount)}`}</text>; })}
        </svg>
      </div>
      <div className="chart-legend" aria-label="Chart legend">
        <span><i className="legend-line" />Bills and income</span>
        <span><i className="legend-line dashed" />With everyday spending ({moneyIn(fc.everydayPerDay, "EUR")} a day)</span>
        <span><i className="legend-dot bill-dot" />Bill</span>
        <span><i className="legend-dot income-dot" />Income</span>
      </div>
      {fc.timeline.length > 0 && <Section id="cashflow-events" nested title="Bills and income in this period" summary={`${fc.timeline.length} events`}><ul className="events" aria-label="Bills and income in the next 30 days">
        {fc.timeline.map((e, k) => <li key={k}><span className="date muted small">{shortDate(e.date)}</span><span className="grow">{e.description}</span>
          <b className={e.kind === "inflow" ? "good" : ""}>{e.kind === "inflow" ? "+" : "−"}{moneyIn(e.amount, "EUR")}</b></li>)}
      </ul></Section>}
      {err && <p className="bad small">Could not update this forecast. {friendlyError(err)}</p>}
      {fc.skippedAccounts > 0 && <p className="muted small">{fc.skippedAccounts} account(s) left out because no exchange rate was available.</p>}
    </Section>
  );
}
