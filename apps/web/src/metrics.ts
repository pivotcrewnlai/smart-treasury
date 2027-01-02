// Pure helpers behind the dashboard's numbers and messages. No imports, so scripts/metrics-unit.ts can run them without a browser.

/** Most transactions one request can return (the API's own cap). A full page means some were left out. */
export const TXN_LIMIT = 10_000;
export const isCut = (rows: number) => rows >= TXN_LIMIT;

/** Spending compared with the period before, or null when the comparison would mislead: almost nothing to compare with,
 *  or a jump so large that the earlier period is probably only partly synced. */
export function spendChange(spend: number, prior: number): number | null {
  if (prior < 50) return null;
  const change = (spend - prior) / prior;
  return change <= 4 ? change : null;
}

export type Headline = { label: string; value: number | null; netWorth: number | null; projected: number | null; trend: number[] };
/** The main number. The forecast covers cash only, so the headline next to it is cash too; net worth (after debts) is given apart. */
export function headline(fc: { startingCash: number; series: { realistic: number }[] } | null, net: { total: number } | null): Headline {
  if (!fc) return { label: net ? "Net worth" : "Cash now", value: net?.total ?? null, netWorth: null, projected: null, trend: [] };
  return { label: "Cash now", value: fc.startingCash, netWorth: net?.total ?? null, projected: fc.series[fc.series.length - 1]?.realistic ?? null,
    trend: [fc.startingCash, ...fc.series.map((p) => p.realistic)] };
}

/** Turns "500 {json}" and browser network errors into something a person can act on. */
export function friendlyError(message: string): string {
  const status = /^(\d{3}) /.exec(message)?.[1];
  if (status) return status.startsWith("5") ? `The server had a problem (${status}). Check that the API is running, then reload.` : `The server refused the request (${status}).`;
  return /failed to fetch|networkerror|load failed/i.test(message) ? "Could not reach the server. Check that it is running, then reload." : message;
}

/** For views that refetch when a filter changes: only the most recent request may report back, however late older ones answer. */
export function latestOnly() {
  let newest = 0;
  return <T,>(request: Promise<T>, onData: (v: T) => void, onError: (e: Error) => void) => {
    const id = ++newest;
    request.then((v) => { if (id === newest) onData(v); }, (e) => { if (id === newest) onError(e as Error); });
  };
}

/** Stored amounts are positive for money out. People read spending as negative, so the export uses the same signs as the table. */
export const signedForExport = (stored: number) => (stored === 0 ? 0 : -stored).toFixed(2);

/** Round axis values (0, 2000, 4000…) that cover lo to hi in about three steps. */
export function roundTicks(lo: number, hi: number): number[] {
  const raw = Math.max(hi - lo, 1) / 3, power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * power).find((s) => s >= raw * 0.999)!;
  const first = Math.floor(lo / step), last = Math.ceil(hi / step);
  return Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step);
}

export type Alert = { id: string; type: string; severity: string; title: string; body: string | null; created_at: string; read_at: string | null };
/** The server keeps every alert it ever made. Show those that still matter: a low balance for a day (it is checked again every sync; newest per
 *  account), others for a week. Reconnect alerts are left out because the banner with the Reconnect button already covers them. */
export function currentAlerts(alerts: Alert[], now: number): Alert[] {
  const seen = new Set<string>();
  return [...alerts].sort((a, b) => b.created_at.localeCompare(a.created_at)).filter((a) => {
    if (a.type === "reauth_needed") return false;
    const low = a.type === "low_balance";
    if (low && seen.has(a.title)) return false;
    if (low) seen.add(a.title);
    return !a.read_at && now - Date.parse(a.created_at) <= (low ? 1 : 7) * 86_400_000;
  }).sort((a, b) => Number(b.severity === "warning") - Number(a.severity === "warning"));
}

/** Which menu item to highlight. `tops` are section positions in page order, `line` is just below the sticky menu. Between sections that sit
 *  side by side, or when the page cannot scroll any further, the one last clicked (`clicked`) wins. */
export function activeSection(tops: [string, number][], line: number, atEnd: boolean, clicked: string): string {
  const pick = tops.find(([id]) => id === clicked);
  if (atEnd) return pick && pick[1] >= 0 ? clicked : tops[tops.length - 1]?.[0] ?? "";
  const top = tops.filter(([, y]) => y <= line).reduce((m, [, y]) => Math.max(m, y), -Infinity);
  if (top === -Infinity) return tops[0]?.[0] ?? "";
  const row = tops.filter(([, y]) => Math.abs(y - top) < 2);
  return pick && row.includes(pick) ? clicked : row[0]![0];
}

/** Several cards need the same data: identical requests made at the same time share one answer. Nothing is kept afterwards.
 *  Call clear() around every change so that a later read cannot join a request from before it. */
export function shareInFlight() {
  const open = new Map<string, Promise<unknown>>();
  return {
    get<T>(key: string, start: () => Promise<T>): Promise<T> {
      const running = open.get(key) as Promise<T> | undefined;
      if (running) return running;
      const p: Promise<T> = start().finally(() => { if (open.get(key) === p) open.delete(key); });
      open.set(key, p);
      return p;
    },
    clear: () => open.clear(),
  };
}

/** Whether a bank refresh contacted any bank. Banks skipped as just updated, or still inside a rate limit (`until`), leave nothing new to load. */
export const refreshChanged = (results: { result: string; until?: string }[]) => results.some((r) => r.result !== "just_updated" && !r.until);

/** The stretches where a line through `values` (one per day) is under `limit`, as [position in days, amount] corners. A crossing between two days
 *  is placed where the drawn line crosses, so the shaded band meets it exactly. */
export function belowLine(values: number[], limit: number): [number, number][][] {
  const runs: [number, number][][] = [];
  let run: [number, number][] | null = null;
  values.forEach((v, i) => {
    const prev = values[i - 1];
    const cross = (): [number, number] => [i - 1 + (limit - prev!) / (v - prev!), limit];
    if (v < limit) {
      if (!run) { run = prev === undefined ? [] : [cross()]; runs.push(run); }
      run.push([i, v]);
    } else if (run) { run.push(cross()); run = null; }
  });
  return runs;
}

/** Bar widths in % on one shared scale, with the earlier period as a mark. No mark when comparing would mislead (see spendChange). */
export function categoryBars<T extends { total: number; prior_total: number }>(rows: T[], comparable: boolean): (T & { change: number | null; width: number; prior: number | null })[] {
  const changed = rows.map((r) => {
    const change = comparable && r.prior_total >= 20 ? (r.total - r.prior_total) / r.prior_total : null;
    return { ...r, change: change !== null && change <= 4 ? change : null };
  });
  const top = Math.max(...changed.map((r) => Math.max(r.total, r.change === null ? 0 : r.prior_total)), 0) || 1;
  return changed.map((r) => ({ ...r, width: (r.total / top) * 100, prior: r.change === null ? null : (r.prior_total / top) * 100 }));
}

export const bankKey = (name: string) => name.trim().toLowerCase();
/** One colour per bank, by name, so it stays the same in every card and when balances change. Show banks in this order where colours touch:
 *  neighbours in it can be told apart by colour-blind readers. */
export function bankColors(names: string[]): Map<string, string> {
  return new Map([...new Set(names.map(bankKey))].sort().map((k, i) => [k, i < 5 ? `var(--bank-${i + 1})` : "var(--muted)"]));
}
