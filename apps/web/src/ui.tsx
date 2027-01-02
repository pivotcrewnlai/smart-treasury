import { useEffect, useMemo, useState, type ReactNode } from "react";
import { friendlyError } from "./metrics";

/** The width of a chart's container. Works for charts that first show a loading card; a closed section has no width yet and keeps the last one. */
export function useChartWidth() {
  const [element, ref] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(720);
  useEffect(() => {
    if (!element) return;
    const update = () => { if (element.clientWidth) setWidth(element.clientWidth); };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return { ref, width };
}

/** One bar split into shares. The figures are in the text next to it; hovering a part names it. */
export function ShareBar({ parts, label }: { parts: { key: string; name: string; value: number; color: string }[]; label: string }) {
  const shown = parts.filter((p) => p.value > 0), total = shown.reduce((s, p) => s + p.value, 0);
  if (!total) return null;
  const text = (p: { name: string; value: number }) => `${p.name} ${Math.round((p.value / total) * 100)}%`;
  return <div className="sharebar" role="img" aria-label={`${label}: ${shown.map(text).join(", ")}`}>
    {shown.map((p) => <span key={p.key} title={text(p)} style={{ flexGrow: p.value, background: p.color }} />)}</div>;
}

export function MetricCard({ label, value, sub, tone = "", valueTone = "", trend, note, noteTone = "", featured = false }:
  { label: string; value: string; sub: string; tone?: string; valueTone?: string; trend?: ReactNode; note?: string; noteTone?: string; featured?: boolean }) {
  return (
    <article className={`tile${featured ? " metric-primary" : ""}`}>
      <div className="muted small tile-l">{label}</div>
      <div className="tile-row"><div className={`big ${valueTone}`}>{value}</div>{trend && <div className="tile-trend">{trend}</div>}</div>
      <div className={`small ${tone || "muted"}`}>{sub}</div>
      {note && <div className={`tile-note small ${noteTone || "muted"}`}>{note}</div>}
    </article>
  );
}

export function LoadingCard({ id, label, height = 180 }: { id?: string; label: string; height?: number }) {
  return <section className="card skel" id={id} style={{ minHeight: height }} aria-busy="true" aria-label={label} />;
}

export function ErrorCard({ id, title, message }: { id: string; title: string; message: string }) {
  return (
    <section className="card error-card" id={id} role="alert">
      <div className="grow"><h2>{title}</h2><p className="muted error-detail">{friendlyError(message)}</p></div>
      <button className="seg" onClick={() => window.location.reload()}>Reload dashboard</button>
    </section>
  );
}

export function EmptyState({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return <div className="empty-state"><span className="empty-mark" aria-hidden="true">—</span><h3>{title}</h3><p className="muted small">{children}</p>{action}</div>;
}

/** A tiny trend line for a card. Decorative: the number next to it is the real content. */
export function Sparkline({ values, bars = false, tone = "" }: { values: number[]; bars?: boolean; tone?: string }) {
  const W = 120, H = 34, P = 3;
  if (values.length < 2) return null;
  const lo = Math.min(...values, bars ? 0 : Infinity), hi = Math.max(...values, bars ? 1 : -Infinity);
  const span = hi - lo || 1;
  const x = (i: number) => P + (i / (values.length - 1)) * (W - 2 * P);
  const y = (v: number) => H - P - ((v - lo) / span) * (H - 2 * P);
  if (bars) {
    const bw = (W - 2 * P) / values.length;
    return <svg className={`spark ${tone}`} viewBox={`0 0 ${W} ${H}`} aria-hidden="true" preserveAspectRatio="none">
      {values.map((v, i) => <rect key={i} x={P + i * bw + 0.5} width={Math.max(bw - 1, 0.8)} y={y(v)} height={Math.max(H - P - y(v), 0)} rx="1" />)}</svg>;
  }
  const d = values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
  return <svg className={`spark ${tone}`} viewBox={`0 0 ${W} ${H}`} aria-hidden="true" preserveAspectRatio="none">
    <path className="area" d={`${d}L${x(values.length - 1).toFixed(1)},${H}L${x(0).toFixed(1)},${H}Z`} /><path className="line" d={d} /></svg>;
}

export type Dir = "asc" | "desc";
/** Sort state for a table or list: click a column to sort by it, click again to flip. */
export function useSort<K extends string>(initial: K, dir: Dir = "desc") {
  const [state, set] = useState<{ key: K; dir: Dir }>({ key: initial, dir });
  const toggle = (key: K, first: Dir = "desc") => set((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: first }));
  return { ...state, toggle, set: (key: K, d: Dir) => set({ key, dir: d }) };
}
export function sortBy<T, K extends string>(rows: T[], key: K, dir: Dir, get: Record<K, (r: T) => string | number | null>): T[] {
  const g = get[key], m = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = g(a), y = g(b);
    if (x === y) return 0;
    if (x === null) return 1; // empty values always last
    if (y === null) return -1;
    return (typeof x === "string" && typeof y === "string" ? x.localeCompare(y) : (x as number) < (y as number) ? -1 : 1) * m;
  });
}

/** Column header that sorts. The arrow and aria-sort tell you which way. */
export function SortTh<K extends string>({ k, s, children, first = "desc", right = false }:
  { k: K; s: { key: K; dir: Dir; toggle: (k: K, first?: Dir) => void }; children: ReactNode; first?: Dir; right?: boolean }) {
  const on = s.key === k;
  return (
    <th scope="col" className={right ? "r" : ""} aria-sort={on ? (s.dir === "asc" ? "ascending" : "descending") : "none"}>
      <button className="thbtn" onClick={() => s.toggle(k, first)}>{children}<span className="arrow" aria-hidden="true">{on ? (s.dir === "asc" ? "▲" : "▼") : ""}</span></button>
    </th>
  );
}

/** A row of chips to pick one option, with counts. */
export function Chips<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: { v: T; label: string; n?: number }[]; label: string }) {
  return (
    <div className="chips" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.v} className={`chipbtn${o.v === value ? " on" : ""}`} aria-pressed={o.v === value} onClick={() => onChange(o.v)}>{o.label}{o.n !== undefined && <span className="cnt">{o.n}</span>}</button>
      ))}
    </div>
  );
}

export function usePaging<T>(rows: T[], size: number, resetKey: string) {
  const [state, setState] = useState({ page: 0, key: resetKey });
  const page = state.key === resetKey ? state.page : 0; // a new filter always starts on page 1
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const p = Math.min(page, pages - 1);
  const slice = useMemo(() => rows.slice(p * size, p * size + size), [rows, p, size]);
  return { slice, page: p, pages, set: (n: number) => setState({ page: Math.max(0, Math.min(n, pages - 1)), key: resetKey }), from: rows.length ? p * size + 1 : 0, to: Math.min(rows.length, p * size + size) };
}
