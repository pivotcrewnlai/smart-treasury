import { useEffect, useState } from "react";
import { api } from "./api";
import { moneyAuto, shortDate } from "./format";

type Net = { currency: string; total: number };
type Fc = { lowestRealistic: { date: string; amount: number }; warnBelow: number };
type Bills = { totals: { next7: { total: number }; next30: { total: number } } };
type Sp = { spend: number; prior_spend: number; days: number };

/** The four answers at the top: money now, lowest point ahead, bills this week, spending vs last month. */
export function Summary({ reloadKey }: { reloadKey: number }) {
  const [net, setNet] = useState<Net | null>(null);
  const [fc, setFc] = useState<Fc | null>(null);
  const [bills, setBills] = useState<Bills | null>(null);
  const [sp, setSp] = useState<Sp | null>(null);
  useEffect(() => {
    api<Net>("/networth").then(setNet).catch(() => setNet(null));
    api<Fc>("/forecast").then(setFc).catch(() => setFc(null));
    api<Bills>("/bills?days=30").then(setBills).catch(() => setBills(null));
    api<Sp>("/spending/overview?days=30").then(setSp).catch(() => setSp(null));
  }, [reloadKey]);
  if (!net && !fc && !bills && !sp) return <div className="tiles"><div className="tile skel" style={{ minHeight: 104 }} /><div className="tile skel" /><div className="tile skel" /><div className="tile skel" /></div>;
  const delta = sp && sp.prior_spend >= 50 ? (sp.spend - sp.prior_spend) / sp.prior_spend : null;
  const low = fc && fc.lowestRealistic.amount < fc.warnBelow;
  return (
    <div className="tiles" id="overview">
      <Tile label="Money now" value={net ? moneyAuto(net.total) : "–"} sub="all connected accounts, in EUR" />
      <Tile label="Lowest point, next 30 days" value={fc ? moneyAuto(fc.lowestRealistic.amount) : "–"} tone={low ? "bad" : ""}
        sub={fc ? `on ${shortDate(fc.lowestRealistic.date)} if you spend as usual` : ""} />
      <Tile label="Bills, next 7 days" value={bills ? moneyAuto(bills.totals.next7.total) : "–"} sub={bills ? `${moneyAuto(bills.totals.next30.total)} in the next 30 days` : ""} />
      <Tile label="Spent, last 30 days" value={sp ? moneyAuto(sp.spend) : "–"} tone={delta === null ? "" : delta > 0.1 ? "bad" : delta < -0.1 ? "good" : ""}
        sub={delta === null ? "not enough earlier history to compare" : `${delta >= 0 ? "▲" : "▼"} ${Math.abs(Math.round(delta * 100))}% vs the 30 days before`} />
    </div>
  );
}

function Tile({ label, value, sub, tone = "" }: { label: string; value: string; sub: string; tone?: string }) {
  return <div className="tile"><div className="muted small">{label}</div><div className="big">{value}</div><div className={`small ${tone || "muted"}`}>{sub}</div></div>;
}
