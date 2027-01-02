import { useEffect, useState, type KeyboardEvent, type PointerEvent } from "react";
import { api } from "./api";
import { money, moneyIn, shortDate } from "./format";
import { belowLine, friendlyError, roundTicks } from "./metrics";
import { applyScenario, eventKey } from "./scenario";
import { Section } from "./Section";
import { ErrorCard, LoadingCard, useChartWidth } from "./ui";

type Pt = { date: string; certain: number; realistic: number };
type Ev = { date: string; description: string; kind: "inflow" | "outflow"; amount: number };
type Fc = { startingCash: number; skippedAccounts: number; everydayPerDay: number; series: Pt[]; timeline: Ev[];
  lowestCertain: { date: string; amount: number }; lowestRealistic: { date: string; amount: number }; warnBelow: number };

const H = 240, L = 68, R = 16, T = 26, B = 30;

/** Projected cash for the next 30 days: a solid line with only bills and income, a dashed one that also subtracts usual everyday spending. */
export function CashFlow({ reloadKey }: { reloadKey: number }) {
  const [fc, setFc] = useState<Fc | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [at, setAt] = useState<number | null>(null); // day being read, by pointer or arrow keys
  const [off, setOff] = useState<ReadonlySet<string>>(new Set()); // what-if: bills and income left out
  const [daily, setDaily] = useState<number | null>(null); // what-if: spending per day, null = as usual
  const { ref: chartRef, width: W } = useChartWidth();
  useEffect(() => { api<Fc>("/forecast").then((d) => { setFc(d); setErr(null); }).catch((e) => setErr(String(e.message ?? e))); }, [reloadKey]);
  if (!fc) return err ? <ErrorCard id="cashflow" title="Cash flow" message={err} /> : <LoadingCard id="cashflow" label="Loading cash flow" height={360} />;
  if (!fc.series.length) return null;

  // The chart shows the what-if version; the card's summary and warning keep to the real forecast.
  const now = applyScenario(fc, off, daily);
  const reset = () => { setOff(new Set()); setDaily(null); };
  const flip = (key: string) => setOff((s) => { const n = new Set(s); if (!n.delete(key)) n.add(key); return n; });
  const usual = Math.round(fc.everydayPerDay), most = Math.max(usual * 2, 50);
  const spend = (v: number) => { const n = Math.round(Math.min(Math.max(v || 0, 0), most)); setDaily(n === usual ? null : n); };
  const vals = [...fc.series, ...now.series].flatMap((p) => [p.certain, p.realistic]);
  const ticks = roundTicks(Math.min(...vals, 0), Math.max(...vals, fc.warnBelow));
  const lo = ticks[0]!, hi = ticks[ticks.length - 1]!;
  const x = (i: number) => L + (i / (now.series.length - 1)) * (W - L - R);
  const y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const line = (series: Pt[]) => series.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.realistic).toFixed(1)}`).join(" ");
  // Bills and income move money on a single day, so the solid line steps instead of sloping.
  const step = now.series.map((p, i) => i ? `H${x(i).toFixed(1)}V${y(p.certain).toFixed(1)}` : `M${x(0).toFixed(1)},${y(p.certain).toFixed(1)}`).join("");
  const area = `${step}V${y(0).toFixed(1)}H${x(0).toFixed(1)}Z`;
  const big = [...now.timeline].sort((p, q) => q.amount - p.amount).slice(0, 1);
  const idx = new Map(now.series.map((p, i) => [p.date, i]));
  const real = fc.lowestRealistic, low = now.low;
  const warn = real.amount < fc.warnBelow;
  const li = idx.get(low.date) ?? 0;
  // The band under the safety line follows the dashed line, the one the warning is about.
  const short = belowLine(now.series.map((p) => p.realistic), fc.warnBelow)
    .map((run) => `${run.map(([i, v], k) => `${k ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("")}L${x(run[run.length - 1]![0]).toFixed(1)},${y(fc.warnBelow).toFixed(1)}L${x(run[0]![0]).toFixed(1)},${y(fc.warnBelow).toFixed(1)}Z`).join("");
  const lowAt = { x: Math.min(Math.max(x(li), L + 40), W - R - 40), y: y(low.amount) + 22 < H - B ? y(low.amount) + 20 : Math.max(T + 12, y(low.amount) - 14) }; // under the point, where no line runs, if it fits
  const lastDay = now.series.length - 1;
  const day = at === null ? null : now.series[Math.min(at, lastDay)]!;
  const dayEvents = day ? now.timeline.filter((e) => e.date === day.date) : [];
  const point = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    setAt(Math.max(0, Math.min(lastDay, Math.round((((e.clientX - box.left) / box.width) * W - L) / (W - L - R) * lastDay))));
  };
  const keys = (e: KeyboardEvent) => {
    const next = { ArrowRight: at === null ? 0 : Math.min(at + 1, lastDay), ArrowLeft: at === null ? lastDay : Math.max(at - 1, 0), Home: 0, End: lastDay }[e.key];
    if (next !== undefined) { e.preventDefault(); setAt(next); }
  };
  return (
    <Section id="cashflow" title="Cash flow, next 30 days" defaultOpen
      summary={<>lowest {money(real.amount)} on {shortDate(real.date)}</>}
      alert={warn ? `Your cash could drop to ${money(real.amount)} on ${shortDate(real.date)} if you spend as usual.` : null}>
      {now.active && <div className="whatif" role="status"><span className="chip">What if</span>
        <span className="grow">Low {money(low.amount)} on {shortDate(low.date)}, was {money(real.amount)}{real.date === low.date ? "" : ` on ${shortDate(real.date)}`}</span>
        <button className="seg" onClick={reset}>Reset</button></div>}
      <div className="chartwrap scrub" ref={chartRef} tabIndex={0} role="group" aria-label="Projected cash over the next 30 days. Use the left and right arrow keys to read each day." onKeyDown={keys} onBlur={() => setAt(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} aria-hidden="true" onPointerMove={point} onPointerDown={point} onPointerLeave={(e) => { if (e.pointerType === "mouse") setAt(null); }}>
          {ticks.map((v) => <g key={v}><line className="grid" x1={L} x2={W - R} y1={y(v)} y2={y(v)} /><text className="axis" x={L - 6} y={y(v) + 4} textAnchor="end">{money(v)}</text></g>)}
          {lo < 0 && hi > 0 && <line x1={L} x2={W - R} y1={y(0)} y2={y(0)} className="zero" />}
          {[0, 10, 20, 30].map((i) => now.series[i] && <text key={i} className="axis" x={x(i)} y={H - 6} textAnchor={i === 0 ? "start" : i === 30 ? "end" : "middle"}>{shortDate(now.series[i]!.date)}</text>)}
          <path d={area} fill="var(--accent)" opacity=".07" />
          {short && <path className="shortfall" d={short} />}
          <line className="safety" x1={L} x2={W - R} y1={y(fc.warnBelow)} y2={y(fc.warnBelow)} />
          <path d={step} fill="none" stroke="var(--accent)" strokeWidth="1.75" strokeLinejoin="round" />
          {now.active && <path className="real-line" d={line(fc.series)} />}
          <path d={line(now.series)} fill="none" stroke="var(--ink)" strokeWidth="2.25" strokeDasharray="6 4" strokeLinejoin="round" />
          {now.timeline.map((e, k) => { const i = idx.get(e.date); return i === undefined ? null :
            e.kind === "inflow"
              ? <circle key={k} cx={x(i)} cy={y(now.series[i]!.certain)} r="4.5" fill="var(--good)" style={{ stroke: "var(--card)" }} strokeWidth="1.5" />
              : <rect key={k} x={x(i) - 4} y={y(now.series[i]!.certain) - 4} width="8" height="8" transform={`rotate(45 ${x(i)} ${y(now.series[i]!.certain)})`} fill="var(--muted)" style={{ stroke: "var(--card)" }} strokeWidth="1.5" />; })}
          <circle cx={x(li)} cy={y(low.amount)} r="5" fill="var(--card)" stroke="var(--ink)" strokeWidth="2" />
          <text className="axis strong" x={lowAt.x} y={lowAt.y} textAnchor="middle">{`Low ${money(low.amount)}`}</text>
          {big.map((e, k) => { const i = idx.get(e.date); if (i === undefined) return null;
            const lx = Math.min(Math.max(x(i), L + 60), W - R - 60), ly = Math.max(T - 8, y(now.series[i]!.certain) - 12);
            if (Math.abs(lx - lowAt.x) < 120 && Math.abs(ly - lowAt.y) < 16) return null; // the low point matters more
            return <text key={`l${k}`} className="axis strong" x={lx} y={ly} textAnchor="middle">{`${e.description} ${e.kind === "inflow" ? "+" : "−"}${money(e.amount)}`}</text>; })}
          {day && <g className="scrub-mark"><line x1={x(at!)} x2={x(at!)} y1={T} y2={H - B} /><circle cx={x(at!)} cy={y(day.certain)} r="4" fill="var(--accent)" /><circle cx={x(at!)} cy={y(day.realistic)} r="4" fill="var(--ink)" /></g>}
        </svg>
        {/* On a phone it would cover the chart; the line of text below says the same. */}
        {day && W >= 440 && <div className="chart-tip" aria-hidden="true" style={at! > lastDay / 2 ? { right: W - x(at!) + 12 } : { left: x(at!) + 12 }}>
          <b>{shortDate(day.date)}</b>
          <span>With everyday spending<b>{money(day.realistic)}</b></span>
          <span>Bills and income only<b>{money(day.certain)}</b></span>
          {dayEvents.slice(0, 4).map((e, k) => <span key={k} className="tip-event"><i>{e.description}</i><b>{e.kind === "inflow" ? "+" : "−"}{money(e.amount)}</b></span>)}
          {dayEvents.length > 4 && <span className="tip-event">and {dayEvents.length - 4} more</span>}
        </div>}
      </div>
      <p className="scrub-read small" aria-live="polite">{day
        ? <><b>{shortDate(day.date)}</b> {money(day.realistic)} with everyday spending · {money(day.certain)} bills and income only{dayEvents.map((e, k) => <span key={k}> · {e.description} {e.kind === "inflow" ? "+" : "−"}{money(e.amount)}</span>)}</>
        : <span className="muted">Point at a day, or use the arrow keys, to read it.</span>}</p>
      <div className="chart-legend" aria-label="Chart legend">
        <span><i className="legend-line" />Bills and income</span>
        <span><i className="legend-line dashed" />With everyday spending ({moneyIn(now.perDay, "EUR")} a day)</span>
        {now.active && <span><i className="legend-line real-key" />Real forecast</span>}
        <span><i className="legend-line safety-key" />Safety line {money(fc.warnBelow)}</span>
        {short && <span><i className="legend-band" />Below the safety line</span>}
        <span><i className="legend-dot bill-dot" />Bill</span>
        <span><i className="legend-dot income-dot" />Income</span>
      </div>
      <Section id="cashflow-events" nested title="What if? Bills, income and spending" summary={`${fc.timeline.length} events`}>
        <p className="muted small">See what changes if a bill or income is left out, or you spend more or less. Nothing is saved.</p>
        <div className="whatif-daily"><label htmlFor="whatif-spend">Everyday spending a day</label>
          <input id="whatif-spend" type="range" min={0} max={most} step={1} value={daily ?? usual} onChange={(e) => spend(Number(e.target.value))} aria-valuetext={`${money(daily ?? usual)} a day`} />
          <input type="number" inputMode="numeric" min={0} max={most} step={1} value={daily ?? usual} onChange={(e) => spend(Number(e.target.value))} aria-label="Everyday spending a day, as a number" />
          <span className="muted small">usually {money(usual)}</span></div>
        {fc.timeline.length > 0 && <ul className="events" aria-label="Bills and income in the next 30 days">
          {fc.timeline.map((e, k) => { const key = eventKey(e), out = off.has(key); return <li key={k} className={out ? "out" : ""}><label>
            <input type="checkbox" checked={!out} onChange={() => flip(key)} aria-label={`Include ${e.description}, ${shortDate(e.date)}`} />
            <span className="date muted small">{shortDate(e.date)}</span><span className="grow">{e.description}</span>
            <b className={e.kind === "inflow" ? "good" : ""}>{e.kind === "inflow" ? "+" : "−"}{moneyIn(e.amount, "EUR")}</b></label></li>; })}
        </ul>}
      </Section>
      {err && <p className="bad small">Could not update this forecast. {friendlyError(err)}</p>}
      {fc.skippedAccounts > 0 && <p className="muted small">{fc.skippedAccounts} account(s) left out because no exchange rate was available.</p>}
    </Section>
  );
}
