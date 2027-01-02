import { useEffect, useState } from "react";
import { api } from "./api";
import { moneyAuto, shortDate } from "./format";
import { Sparkline } from "./ui";

type Net = { currency: string; total: number };
type Fc = { lowestRealistic: { date: string; amount: number }; warnBelow: number; series: { date: string; realistic: number }[] };
type Bills = { bills: { name: string; nextDate: string; overdue: boolean }[]; totals: { next7: { total: number }; next30: { total: number } } };
type Sp = { spend: number; prior_spend: number; income: number; days: number; n: number; daily: { total: number }[] };
type Acc = { id: string };

/** The headline numbers at the top: each with the one fact that explains it, and a small trend where there is one. */
export function Summary({ reloadKey }: { reloadKey: number }) {
  const [net, setNet] = useState<Net | null>(null);
  const [fc, setFc] = useState<Fc | null>(null);
  const [bills, setBills] = useState<Bills | null>(null);
  const [sp, setSp] = useState<Sp | null>(null);
  const [acc, setAcc] = useState<Acc[] | null>(null);
  useEffect(() => {
    api<Net>("/networth").then(setNet).catch(() => setNet(null));
    api<Fc>("/forecast").then(setFc).catch(() => setFc(null));
    api<Bills>("/bills?days=30").then(setBills).catch(() => setBills(null));
    api<Sp>("/spending/overview?days=30").then(setSp).catch(() => setSp(null));
    api<Acc[]>("/accounts").then(setAcc).catch(() => setAcc(null));
  }, [reloadKey]);
  if (!net && !fc && !bills && !sp) return <div className="tiles"><div className="tile skel" style={{ minHeight: 120 }} /><div className="tile skel" /><div className="tile skel" /><div className="tile skel" /><div className="tile skel" /></div>;
  const delta = sp && sp.prior_spend >= 50 ? (sp.spend - sp.prior_spend) / sp.prior_spend : null;
  const low = fc && fc.lowestRealistic.amount < fc.warnBelow;
  const nextBill = bills?.bills.find((b) => !b.overdue);
  const overdue = bills?.bills.filter((b) => b.overdue).length ?? 0;
  const kept = sp ? sp.income - sp.spend : null;
  const last = fc?.series[fc.series.length - 1]?.realistic;
  return (
    <div className="tiles" id="overview">
      <Tile label="Money now" value={net ? moneyAuto(net.total) : "–"} sub={acc ? `${acc.length} account${acc.length === 1 ? "" : "s"}, in EUR` : "all connected accounts, in EUR"}
        trend={fc ? <Sparkline values={[net?.total ?? fc.series[0]?.realistic ?? 0, ...fc.series.map((p) => p.realistic)]} tone={low ? "bad" : ""} /> : null}
        note={last !== undefined && net ? `${moneyAuto(last)} in 30 days` : undefined} />
      <Tile label="Lowest point, next 30 days" value={fc ? moneyAuto(fc.lowestRealistic.amount) : "–"} tone={low ? "bad" : ""}
        sub={fc ? `on ${shortDate(fc.lowestRealistic.date)} if you spend as usual` : ""} note={low ? "below your safety line" : fc ? "above your safety line" : undefined} noteTone={low ? "bad" : "good"} />
      <Tile label="Bills, next 7 days" value={bills ? moneyAuto(bills.totals.next7.total) : "–"} sub={bills ? `${moneyAuto(bills.totals.next30.total)} in the next 30 days` : ""}
        note={overdue > 0 ? `${overdue} not seen yet` : nextBill ? `next: ${nextBill.name}, ${shortDate(nextBill.nextDate)}` : undefined} noteTone={overdue > 0 ? "bad" : ""} />
      <Tile label="Spent, last 30 days" value={sp ? moneyAuto(sp.spend) : "–"} tone={delta === null ? "" : delta > 0.1 ? "bad" : delta < -0.1 ? "good" : ""}
        sub={delta === null ? "not enough earlier history to compare" : `${delta >= 0 ? "▲" : "▼"} ${Math.abs(Math.round(delta * 100))}% vs the 30 days before`}
        trend={sp ? <Sparkline values={sp.daily.map((d) => d.total)} bars /> : null} />
      <Tile label="Kept, last 30 days" value={kept === null ? "–" : moneyAuto(kept)} tone={kept === null ? "" : kept < 0 ? "bad" : "good"}
        sub={sp ? `${moneyAuto(sp.income)} in, ${moneyAuto(sp.spend)} out` : ""} note={sp && sp.income > 0 && kept !== null ? `${Math.round((kept / sp.income) * 100)}% of income` : undefined} />
    </div>
  );
}

function Tile({ label, value, sub, tone = "", trend, note, noteTone = "" }:
  { label: string; value: string; sub: string; tone?: string; trend?: React.ReactNode; note?: string; noteTone?: string }) {
  return (
    <div className="tile">
      <div className="muted small tile-l">{label}</div>
      <div className="tile-row"><div className="big">{value}</div>{trend && <div className="tile-trend">{trend}</div>}</div>
      <div className={`small ${tone || "muted"}`}>{sub}</div>
      {note && <div className={`tile-note small ${noteTone || "muted"}`}>{note}</div>}
    </div>
  );
}
