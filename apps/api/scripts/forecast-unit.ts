// Pure checks of the cash-flow maths (no database, no network). Run: npm -w apps/api run test:forecast
const { dailyAverage, buildSeries, lowest } = await import("../src/services/forecastMath.js");

let failed = 0;
const eq = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`);
  if (!ok) failed++;
};
const T = "2027-01-01";

eq("90 days of history: total / 90", dailyAverage(900, "2026-10-01", T), 10);
eq("older history still uses the 90-day window", dailyAverage(900, "2025-01-01", T), 10);
eq("10 days of history is averaged over 30, not 10", dailyAverage(300, "2026-12-22", T), 10);
eq("no history or no spending gives 0", [dailyAverage(500, null, T), dailyAverage(0, "2026-10-01", T)], [0, 0]);

const s = buildSeries(1000, [{ date: "2027-01-05", kind: "outflow", amount: 200 }, { date: "2027-01-10", kind: "inflow", amount: 500 }], 20, T, 30);
eq("31 points, today first", [s.length, s[0]!.date, s[30]!.date], [31, "2027-01-01", "2027-01-31"]);
eq("day 0 has nothing subtracted for everyday spending", [s[0]!.certain, s[0]!.realistic], [1000, 1000]);
eq("bill lands on its day in both lines", [s[4]!.certain, s[4]!.realistic], [800, 720]);
eq("income lifts the line", [s[9]!.certain, s[9]!.realistic], [1300, 1120]);
eq("realistic runs below certain by daily x days", s[30]!.certain - s[30]!.realistic, 600);
eq("an event today counts on day 0", buildSeries(100, [{ date: T, kind: "outflow", amount: 30 }], 0, T, 2)[0]!.certain, 70);
eq("lowest finds the dip and its date", lowest(buildSeries(100, [{ date: "2027-01-03", kind: "outflow", amount: 150 }, { date: "2027-01-06", kind: "inflow", amount: 400 }], 0, T, 10), "certain"), { date: "2027-01-03", amount: -50 });
eq("no events, no spending: flat", new Set(buildSeries(250, [], 0, T, 5).map((p) => p.certain)).size, 1);

if (failed) { console.error(`${failed} failed`); process.exit(1); }
