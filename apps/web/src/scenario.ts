/** The "what if" version of the cash-flow forecast: leave out some bills or income, or spend more or less per day. Nothing is saved.
 *  Uses the server's own maths, so with nothing changed it gives the same lines. */
import { buildSeries, lowest, type Event, type Point } from "../../api/src/services/forecastMath";

export type NamedEvent = Event & { description: string };
type Forecast<E extends NamedEvent> = { startingCash: number; everydayPerDay: number; series: Point[]; timeline: E[]; lowestRealistic: { date: string; amount: number } };

/** One switch per bill or income: a weekly bill goes off on all its dates. */
export const eventKey = (e: NamedEvent) => `${e.kind}:${e.description}`;

export function applyScenario<E extends NamedEvent>(fc: Forecast<E>, off: ReadonlySet<string>, daily: number | null) {
  const timeline = fc.timeline.filter((e) => !off.has(eventKey(e)));
  const perDay = daily ?? fc.everydayPerDay;
  if (!fc.series.length || (timeline.length === fc.timeline.length && perDay === fc.everydayPerDay))
    return { active: false, series: fc.series, timeline: fc.timeline, perDay: fc.everydayPerDay, low: fc.lowestRealistic };
  const series = buildSeries(fc.startingCash, timeline, perDay, fc.series[0]!.date, fc.series.length - 1);
  return { active: true, series, timeline, perDay, low: lowest(series, "realistic") };
}
