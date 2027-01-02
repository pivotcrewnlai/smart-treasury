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
