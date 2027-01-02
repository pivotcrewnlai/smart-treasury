// Pure checks of the "what if" forecast (no browser, no network). Run: npm -w apps/web run test:metrics
import { buildSeries, lowest } from "../../api/src/services/forecastMath";
const { applyScenario, eventKey } = await import("../src/scenario");

let failed = 0;
const eq = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`);
  if (!ok) failed++;
};
const timeline = [
  { date: "2027-01-01", description: "Gym", kind: "outflow" as const, amount: 10.05 }, { date: "2027-01-03", description: "Rent", kind: "outflow" as const, amount: 900 },
  { date: "2027-01-08", description: "Gym", kind: "outflow" as const, amount: 10.05 }, { date: "2027-01-10", description: "Gym", kind: "inflow" as const, amount: 500 },
];
const series = buildSeries(1000, timeline, 20.5, "2027-01-01", 30);
const fc = { startingCash: 1000, everydayPerDay: 20.5, series, timeline, lowestRealistic: lowest(series, "realistic") };
const none = new Set<string>();
const end = (s: { series: { certain: number; realistic: number }[] }) => { const p = s.series[s.series.length - 1]!; return [p.certain, p.realistic]; };

const same = applyScenario(fc, none, null);
eq("nothing changed: exactly the server's forecast, not marked as what-if", [same.active, same.series === fc.series, same.low], [false, true, fc.lowestRealistic]);
const again = applyScenario(fc, none, 20.5);
eq("the same maths as the server", again.series, fc.series);
eq("the usual amount is not a change", again.active, false);
const noGym = applyScenario(fc, new Set([eventKey(timeline[0]!)]), null);
eq("a repeating bill goes off on all its dates; income with the same name stays", end(noGym), [600, -15]);
eq("its events are gone from the chart", noGym.timeline.map((e) => `${e.kind} ${e.description}`), ["outflow Rent", "inflow Gym"]);
const frugal = applyScenario(fc, none, 0);
eq("no daily spending: both lines are the same", frugal.series.every((p) => p.certain === p.realistic), true);
eq("the low point moves with it", [frugal.active, frugal.low], [true, { date: "2027-01-08", amount: 79.9 }]);
eq("a bill that no longer exists is not a change", applyScenario(fc, new Set(["outflow:Old"]), null).active, false);
eq("the forecast itself is never altered", [fc.timeline.length, fc.series === series, fc.everydayPerDay], [4, true, 20.5]);

if (failed) { console.error(`${failed} failed`); process.exit(1); }
