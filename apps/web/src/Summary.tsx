import { useEffect, useState } from "react";
import { api } from "./api";
import { moneyAuto, shortDate } from "./format";
import { headline, spendChange } from "./metrics";
import { ErrorCard, MetricCard, Sparkline } from "./ui";

type Net = { currency: string; total: number };
type Fc = { startingCash: number; lowestRealistic: { date: string; amount: number }; warnBelow: number; series: { date: string; realistic: number }[] };
type Due = { name: string; nextDate: string; overdue: boolean; automatic: boolean };
type Bills = { bills: Due[]; automatic: Due[]; paid: Due[]; totals: { next7: { total: number; automatic: number }; next30: { total: number } } };
type Sp = { spend: number; prior_spend: number; income: number; days: number; n: number; daily: { total: number }[] };
type Acc = { id: string };

/** The headline numbers at the top: each with the one fact that explains it, and a small trend where there is one. */
export function Summary({ reloadKey }: { reloadKey: number }) {
  const [net, setNet] = useState<Net | null>(null);
  const [fc, setFc] = useState<Fc | null>(null);
  const [bills, setBills] = useState<Bills | null>(null);
  const [sp, setSp] = useState<Sp | null>(null);
  const [acc, setAcc] = useState<Acc[] | null>(null);
  const [err, setErr] = useState<string | null>(null); // shown only when nothing at all could be loaded
  useEffect(() => {
    const failed = (clear: () => void) => (e: Error) => { clear(); setErr(String(e.message ?? e)); };
    api<Net>("/networth").then(setNet).catch(failed(() => setNet(null)));
    api<Fc>("/forecast").then(setFc).catch(failed(() => setFc(null)));
    api<Bills>("/bills?days=30").then(setBills).catch(failed(() => setBills(null)));
    api<Sp>("/spending/overview?days=30").then(setSp).catch(failed(() => setSp(null)));
    api<Acc[]>("/accounts").then(setAcc).catch(() => setAcc(null));
  }, [reloadKey]);
  if (!net && !fc && !bills && !sp) return err ? <ErrorCard id="summary" title="Overview" message={err} /> : <div className="tiles summary-grid"><div className="tile skel metric-primary" /><div className="tile skel" /><div className="tile skel" /><div className="tile skel" /><div className="tile skel" /></div>;
  const delta = sp ? spendChange(sp.spend, sp.prior_spend) : null;
  const low = fc && fc.lowestRealistic.amount < fc.warnBelow;
  // Automatic and recently paid bills are in the total, so they also count for "next" and "not seen yet".
  const due = bills ? [...bills.bills, ...bills.automatic, ...bills.paid.filter((b) => !b.automatic)] : [];
  const nextBill = due.filter((b) => !b.overdue).sort((a, b) => a.nextDate.localeCompare(b.nextDate))[0];
  const overdue = due.filter((b) => b.overdue).length;
  const kept = sp ? sp.income - sp.spend : null;
  const head = headline(fc, net);
  const accounts = acc ? `${acc.length} account${acc.length === 1 ? "" : "s"}` : "all accounts";
  return (
    <div className="tiles summary-grid">
      <MetricCard featured label={head.label} value={head.value === null ? "–" : moneyAuto(head.value)} sub={head.netWorth === null ? accounts : `${moneyAuto(head.netWorth)} net worth · ${accounts}`}
        trend={head.trend.length ? <Sparkline values={head.trend} tone={low ? "bad" : ""} /> : null}
        note={head.projected !== null ? `${moneyAuto(head.projected)} projected in 30 days` : undefined} noteTone={low ? "bad" : ""} />
      <MetricCard label="Lowest point, next 30 days" value={fc ? moneyAuto(fc.lowestRealistic.amount) : "–"} valueTone={low ? "bad" : ""}
        sub={fc ? `on ${shortDate(fc.lowestRealistic.date)} if you spend as usual` : ""} note={low ? "below your safety line" : fc ? "above your safety line" : undefined} noteTone={low ? "bad" : "good"} />
      <MetricCard label="Bills, next 7 days" value={bills ? moneyAuto(bills.totals.next7.total) : "–"} sub={bills ? `${bills.totals.next7.automatic > 0 ? `${moneyAuto(bills.totals.next7.automatic)} automatic · ` : ""}${moneyAuto(bills.totals.next30.total)} in 30 days` : ""}
        note={overdue > 0 ? `${overdue} not seen yet` : nextBill ? `next: ${nextBill.name}, ${shortDate(nextBill.nextDate)}` : undefined} noteTone={overdue > 0 ? "bad" : ""} />
      <MetricCard label="Spent, last 30 days" value={sp ? moneyAuto(sp.spend) : "–"} tone={delta === null ? "" : delta > 0.1 ? "bad" : delta < -0.1 ? "good" : ""}
        sub={delta === null ? "not enough earlier history to compare" : `${delta >= 0 ? "▲" : "▼"} ${Math.abs(Math.round(delta * 100))}% vs the 30 days before`}
        trend={sp ? <Sparkline values={sp.daily.map((d) => d.total)} bars /> : null} />
      <MetricCard label="Kept, last 30 days" value={kept === null ? "–" : moneyAuto(kept)} valueTone={kept === null ? "" : kept < 0 ? "bad" : "good"}
        sub={sp ? `${moneyAuto(sp.income)} in, ${moneyAuto(sp.spend)} out` : ""} note={sp && sp.income > 0 && kept !== null ? `${Math.round((kept / sp.income) * 100)}% of income` : undefined} />
    </div>
  );
}
