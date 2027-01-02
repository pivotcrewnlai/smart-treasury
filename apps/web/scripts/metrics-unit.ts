// Pure checks of the dashboard's number and error helpers (no browser, no network). Run: npm -w apps/web run test:metrics
const { spendChange, headline, friendlyError, latestOnly, TXN_LIMIT, isCut } = await import("../src/metrics");

let failed = 0;
const eq = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`);
  if (!ok) failed++;
};

eq("change is a fraction of the earlier period", spendChange(120, 100), 0.2);
eq("too little earlier spending: no change shown", spendChange(500, 49), null);
eq("a jump over 400% means thin history, not a real change", spendChange(1000, 100), null);

const series = [{ realistic: 2824 }, { realistic: 1301 }, { realistic: 2582 }];
eq("headline is cash, on the same basis as its projection", headline({ startingCash: 3118, series }, { total: 1268 }),
  { label: "Cash now", value: 3118, netWorth: 1268, projected: 2582, trend: [3118, 2824, 1301, 2582] });
eq("without a forecast it is net worth, and says so", headline(null, { total: 1268 }),
  { label: "Net worth", value: 1268, netWorth: null, projected: null, trend: [] });
eq("with neither there is no number", headline(null, null), { label: "Cash now", value: null, netWorth: null, projected: null, trend: [] });

eq("a full page means rows were left out", [isCut(TXN_LIMIT), isCut(TXN_LIMIT - 1)], [true, false]);

eq("server error", friendlyError('500 {"error":"boom"}'), "The server had a problem (500). Check that the API is running, then reload.");
eq("refused request", friendlyError('404 {"error":"nf"}'), "The server refused the request (404).");
eq("network failure", friendlyError("Failed to fetch"), "Could not reach the server. Check that it is running, then reload.");
eq("a readable message is kept", friendlyError("payments are off"), "payments are off");

// Two requests, the older one answering last: only the newer may be shown.
const shown: string[] = [], late = latestOnly();
let slow!: (v: string) => void, slowFail!: (e: Error) => void;
late(new Promise<string>((r) => { slow = r; }), (v) => shown.push(v), () => shown.push("error"));
late(new Promise<string>((_, r) => { slowFail = r; }), (v) => shown.push(v), () => shown.push("error"));
late(Promise.resolve("7 days"), (v) => shown.push(v), () => shown.push("error"));
await new Promise((r) => setTimeout(r));
slow("90 days"); slowFail(new Error("late failure"));
await new Promise((r) => setTimeout(r));
eq("an older answer or failure never replaces a newer one", shown, ["7 days"]);
late(Promise.reject(new Error("x")), () => shown.push("ok"), (e) => shown.push(e.message));
await new Promise((r) => setTimeout(r));
eq("the newest failure is reported", shown, ["7 days", "x"]);

if (failed) { console.error(`${failed} failed`); process.exit(1); }
