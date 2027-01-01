/** Pure cash-flow maths (no database): the two forecast lines and the everyday-spending average. */

/** Warn when the realistic line falls below this many units of the reporting currency (same default as the low-balance alert). */
export const WARN_BELOW = 100;
const DAY = 864e5;
const addDays = (s: string, n: number) => new Date(Date.parse(`${s}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

export type Event = { date: string; kind: "inflow" | "outflow"; amount: number };
export type Point = { date: string; certain: number; realistic: number };

/** Average everyday spend per day. Short histories use their own length (at least 30 days) so a new account is not averaged down. */
export function dailyAverage(total: number, firstDate: string | null, today: string, windowDays = 90): number {
  if (!firstDate || total <= 0) return 0;
  const span = Math.round((Date.parse(today) - Date.parse(firstDate)) / DAY);
  return Math.round((total / Math.max(30, Math.min(windowDays, span))) * 100) / 100;
}

/**
 * One point per day from today to today+days. `certain` applies only bills and income; `realistic` also subtracts
 * `daily` for every day that has passed (day 0 = today, nothing subtracted yet).
 */
export function buildSeries(cash: number, events: Event[], daily: number, today: string, days = 30): Point[] {
  const r = (n: number) => Math.round(n * 100) / 100;
  const out: Point[] = [];
  let run = cash;
  for (let i = 0; i <= days; i++) {
    const d = addDays(today, i);
    for (const e of events) if (e.date === d) run += e.kind === "inflow" ? e.amount : -e.amount;
    out.push({ date: d, certain: r(run), realistic: r(run - daily * i) });
  }
  return out;
}

export function lowest(series: Point[], key: "certain" | "realistic"): { date: string; amount: number } {
  return series.reduce((m, p) => (p[key] < m.amount ? { date: p.date, amount: p[key] } : m), { date: series[0]!.date, amount: series[0]![key] });
}
