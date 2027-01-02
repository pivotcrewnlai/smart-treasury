import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";
import { money2, moneyAuto, prettyCategory, shortDate } from "./format";
import { isCut, latestOnly, signedForExport, TXN_LIMIT } from "./metrics";
import { Section } from "./Section";
import { Chips, EmptyState, ErrorCard, LoadingCard, SortTh, sortBy, usePaging, useSort } from "./ui";

type Txn = { id: string; posted_date: string; name: string; merchant_name: string | null; amount: number; category: string; pending: boolean; is_transfer: boolean };
type SortKey = "date" | "merchant" | "category" | "amount";
type Kind = "all" | "out" | "in" | "transfer";
const RANGES = [30, 90, 365] as const;
const PAGE = 25;
const label = (t: Txn) => t.merchant_name ?? t.name;
const matchesKind = (t: Txn, kind: Kind) => {
  if (kind === "all") return true;
  if (kind === "transfer") return t.is_transfer;
  return !t.is_transfer && (kind === "out" ? t.amount > 0 : t.amount < 0);
};

/** Every transaction in a table you can search, filter, sort and export. Amounts are in your reporting currency. */
export function Transactions({ reloadKey }: { reloadKey: number }) {
  const [days, setDays] = useState<number>(90);
  const [rows, setRows] = useState<Txn[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("all");
  const [kind, setKind] = useState<Kind>("all");
  const sort = useSort<SortKey>("date", "desc");
  const latest = useRef(latestOnly()).current;
  useEffect(() => {
    setRows(null); setErr(null);
    latest(api<Txn[]>(`/transactions?days=${days}&limit=${TXN_LIMIT}`), setRows, (e) => setErr(String(e.message ?? e)));
  }, [days, reloadKey, latest]);

  const cats = useMemo(() => [...new Set((rows ?? []).map((t) => t.category))].sort((a, b) => prettyCategory(a).localeCompare(prettyCategory(b))), [rows]);
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = (rows ?? []).filter((t) => (cat === "all" || t.category === cat) && matchesKind(t, kind)
      && (!needle || label(t).toLowerCase().includes(needle) || t.name.toLowerCase().includes(needle) || prettyCategory(t.category).toLowerCase().includes(needle)));
    // "amount" sorts by size of the move, so the biggest purchases and the biggest deposits both float to the top.
    return sortBy(list, sort.key, sort.dir, { date: (t) => t.posted_date, merchant: (t) => label(t).toLowerCase(), category: (t) => prettyCategory(t.category).toLowerCase(), amount: (t) => Math.abs(t.amount) });
  }, [rows, q, cat, kind, sort.key, sort.dir]);
  const pg = usePaging(shown, PAGE, `${days}|${q}|${cat}|${kind}|${sort.key}|${sort.dir}`);

  if (err) return <ErrorCard id="transactions" title="Transactions" message={err} />;
  if (!rows) return <LoadingCard id="transactions" label="Loading transactions" height={240} />;
  const out = shown.filter((t) => !t.is_transfer && t.amount > 0).reduce((s, t) => s + t.amount, 0), inn = shown.filter((t) => !t.is_transfer && t.amount < 0).reduce((s, t) => s - t.amount, 0);
  const csv = () => {
    const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
    const body = [["date", "description", "category", "amount", "pending"], ...shown.map((t) => [t.posted_date.slice(0, 10), label(t), prettyCategory(t.category), signedForExport(t.amount), t.pending ? "yes" : "no"])].map((r) => r.map(esc).join(",")).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([body], { type: "text/csv" })); a.download = `transactions-${days}d${isCut(rows.length) ? "-latest-only" : ""}.csv`; a.click(); URL.revokeObjectURL(a.href);
  };
  const cut = isCut(rows.length); // older rows were left out: say so wherever a total or export would look complete
  const filtered = q || cat !== "all" || kind !== "all";
  return (
    <Section id="transactions" title="Transactions" summary={<>{cut ? `latest ${rows.length}` : rows.length} in {days} days · {moneyAuto(out)} out · {moneyAuto(inn)} in</>}>
      <div className="controls">
        <input className="search" type="search" placeholder="Search merchant or category" aria-label="Search transactions" value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="field"><span className="muted small">Category</span>
          <select value={cat} onChange={(e) => setCat(e.target.value)}><option value="all">All categories</option>{cats.map((c) => <option key={c} value={c}>{prettyCategory(c)}</option>)}</select></label>
        <Chips label="Type" value={kind} onChange={setKind} options={[{ v: "all", label: "All" }, { v: "out", label: "Spending" }, { v: "in", label: "Income" }, { v: "transfer", label: "Transfers" }]} />
        <Chips label="Time range" value={String(days)} onChange={(v) => setDays(Number(v))} options={RANGES.map((r) => ({ v: String(r), label: r === 365 ? "1 year" : `${r} days` }))} />
      </div>
      <div className="stats">
        <div><span className="muted small">{filtered ? "Matching" : "Transactions"}</span><b>{shown.length}</b></div>
        <div><span className="muted small">Out</span><b>{moneyAuto(out)}</b></div>
        <div><span className="muted small">In</span><b className="good">{moneyAuto(inn)}</b></div>
        <div><span className="muted small">Net</span><b className={inn - out < 0 ? "bad" : "good"}>{moneyAuto(inn - out)}</b></div>
        <button className="seg export" onClick={csv} disabled={!shown.length}>Export CSV</button>
      </div>
      {shown.length === 0 ? <EmptyState title={rows.length ? "No matching transactions" : "No transactions yet"} action={rows.length ? <button className="seg" onClick={() => { setQ(""); setCat("all"); setKind("all"); }}>Clear filters</button> : undefined}>
        {rows.length ? "Try a different search, category, or transaction type." : `No transactions were found in the last ${days} days.`}
      </EmptyState> : <>
        <div className="tablewrap">
          <table className="dt">
            <thead><tr>
              <SortTh k="date" s={sort}>Date</SortTh><SortTh k="merchant" s={sort} first="asc">Description</SortTh>
              <SortTh k="category" s={sort} first="asc"><span>Category</span></SortTh><SortTh k="amount" s={sort} right>Amount</SortTh>
            </tr></thead>
            <tbody>
              {pg.slice.map((t) => (
                <tr key={t.id}>
                  <td className="muted nowrap">{shortDate(t.posted_date)}</td>
                  <td className="desc">{label(t)}{t.pending && <span className="chip plain">pending</span>}</td>
                  <td><button className="catlink" onClick={() => setCat(t.category)} title="Show only this category">{prettyCategory(t.category)}</button></td>
                  <td className={`r nowrap ${t.amount < 0 ? "good" : ""}`}>{t.amount < 0 ? "+" : "−"}{money2(Math.abs(t.amount))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="pager">
          <span className="muted small">{pg.from}–{pg.to} of {shown.length}{cut ? ` (only the latest ${rows.length} loaded; totals and export cover those)` : ""}</span><span className="grow" />
          <button className="seg" disabled={pg.page === 0} onClick={() => pg.set(pg.page - 1)}>Previous</button>
          <span className="small muted">Page {pg.page + 1} of {pg.pages}</span>
          <button className="seg" disabled={pg.page >= pg.pages - 1} onClick={() => pg.set(pg.page + 1)}>Next</button>
        </div>
      </>}
    </Section>
  );
}
