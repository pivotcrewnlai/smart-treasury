// Pure checks of the dashboard's number and error helpers (no browser, no network). Run: npm -w apps/web run test:metrics
const { spendChange, headline, friendlyError, latestOnly, TXN_LIMIT, isCut, signedForExport, roundTicks, currentAlerts, activeSection, shareInFlight, refreshChanged, belowLine, categoryBars, bankColors } = await import("../src/metrics");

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

// Stored amounts are positive for money out; the table and the export both show money out as negative.
eq("export: spending negative, income positive, no -0.00", [signedForExport(53.99), signedForExport(-2900), signedForExport(0)], ["-53.99", "2900.00", "0.00"]);

eq("axis ticks are round and cover the data", roundTicks(0, 5538), [0, 2000, 4000, 6000]);
eq("axis goes below zero when cash does", roundTicks(-350, 900), [-500, 0, 500, 1000]);
eq("small amounts get small steps", roundTicks(0, 90), [0, 50, 100]);

const NOW = Date.parse("2027-01-10T12:00:00Z"), h = (n: number) => new Date(NOW - n * 36e5).toISOString();
const al = (id: string, type: string, hours: number, x: object = {}) => ({ id, type, severity: type === "low_balance" ? "warning" : "info", title: type, body: id, created_at: h(hours), read_at: null, ...x });
eq("only current, undismissed alerts, warnings first", currentAlerts([
  al("odd", "unusual_txn", 5), al("odd-old", "unusual_txn", 24 * 8), al("odd-read", "unusual_txn", 1, { read_at: h(0) }),
  al("low", "low_balance", 2), al("low-yesterday", "low_balance", 20), al("low-other", "low_balance", 3, { title: "other" }), al("low-old", "low_balance", 30, { title: "third" }),
  al("bank", "reauth_needed", 1)], NOW).map((a: { id: string }) => a.id), ["low", "low-other", "odd"]);

const tops: [string, number][] = [["overview", -900], ["cashflow", -300], ["bills", -300], ["spending", 60], ["accounts", 900]];
eq("menu follows the section under it", activeSection(tops, 100, false, "overview"), "spending");
eq("above the first section it is the first", activeSection([["overview", 280], ["cashflow", 500]], 100, false, "overview"), "overview");
eq("side by side: the left one", activeSection(tops.slice(0, 3), 100, false, "overview"), "cashflow");
eq("side by side: the one you clicked", activeSection(tops.slice(0, 3), 100, false, "bills"), "bills");
eq("at the page end: the last section", activeSection(tops, 100, true, "overview"), "accounts");
eq("at the page end: a visible one you clicked", activeSection([["banks", 300], ["pay", 700]], 100, true, "banks"), "banks");

let started = 0; const share = shareInFlight();
const start = () => { started++; return Promise.resolve(started); };
const both = await Promise.all([share.get("/a", start), share.get("/a", start)]);
eq("the same request at the same time is sent once", [both, started], [[1, 1], 1]);
eq("a later request is sent again", await share.get("/a", start), 2);
const before = share.get("/a", start); share.clear();
eq("after a change, a request never reuses an older answer", [await share.get("/a", start), await before], [4, 3]);
const fails = share.get("/b", () => Promise.reject(new Error("x"))).catch(() => "failed");
eq("a failure is not remembered", [await fails, await share.get("/b", () => Promise.resolve("ok"))], ["failed", "ok"]);

eq("nothing was fetched: no need to reload", [refreshChanged([]), refreshChanged([{ result: "just_updated" }, { result: "rate_limited", until: "2027-01-10T18:00:00Z" }])], [false, false]);
eq("a fetch was tried: reload", ["updated", "failed", "rate_limited"].map((result) => refreshChanged([{ result: "just_updated" }, { result }])), [true, true, true]);

// Shortfall band: [position in days, amount] corners of each stretch under the safety line
eq("never below: no band", belowLine([300, 200, 100], 100), []);
eq("starts and ends where the line crosses, between two days", belowLine([200, 0, 200], 100), [[[0.5, 100], [1, 0], [1.5, 100]]]);
eq("already below on day one, still below at the end", belowLine([50, 20], 100), [[[0, 50], [1, 20]]]);
eq("two dips are two bands", belowLine([200, 0, 200, 0], 100), [[[0.5, 100], [1, 0], [1.5, 100]], [[2.5, 100], [3, 0]]]);
eq("touching the line exactly is not below it", belowLine([200, 100, 200], 100), []);
eq("leaves from a day exactly on the line", belowLine([100, 0], 100), [[[0, 100], [1, 0]]]);
eq("no days, no band", belowLine([], 100), []);

// Category bars share one scale, so a bar and its earlier-period mark can be compared
const cats = [{ total: 200, prior_total: 400 }, { total: 100, prior_total: 10 }, { total: 50, prior_total: 0 }];
eq("bars and marks on one scale, tiny earlier amounts get no mark", categoryBars(cats, true).map((c) => [c.width, c.prior]), [[50, 100], [25, null], [12.5, null]]);
eq("earlier period not comparable: no marks, largest bar is full", categoryBars(cats, false).map((c) => [c.width, c.prior]), [[100, null], [50, null], [25, null]]);
eq("a jump over 400% gets no mark", categoryBars([{ total: 1000, prior_total: 100 }], true)[0]!.prior, null);
eq("nothing spent: no division by zero", categoryBars([{ total: 0, prior_total: 0 }], true)[0]!.width, 0);

// A bank keeps its colour whatever its balance or the order it is listed in
const colors = bankColors(["Revolut", "bunq", "DNB", " BUNQ "]);
eq("colour by name, not by rank; same bank twice is one bank", [...colors], [["bunq", "var(--bank-1)"], ["dnb", "var(--bank-2)"], ["revolut", "var(--bank-3)"]]);
eq("past five banks: grey, never a reused colour", [...bankColors(["a", "b", "c", "d", "e", "f"]).values()].slice(4), ["var(--bank-5)", "var(--muted)"]);

if (failed) { console.error(`${failed} failed`); process.exit(1); }
