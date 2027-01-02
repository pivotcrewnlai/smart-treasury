import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { api } from "./api";
import { moneyIn } from "./format";
import { latestOnly } from "./metrics";
import { parseNorwegian } from "./payInputNo";
import { applyPaste, parsePayInput, type Pasted, type PayDetails } from "./payInput";

export type PayBill = { id: string; source?: "detected" | "manual"; name: string; amount: number; amountBase: number | null; currency: string; payeeIban: string | null; payeeReference: string | null };
type Preview = { kind: "eur" | "nok" | "other"; amount: number; currency: string; payee: string; iban?: string | null; reference?: string | null; epc: string | null;
  account?: string | null; accountValid?: boolean | null; kid?: { value: string | null; ok: boolean; method: string | null } | null; message?: string | null; warnings: string[] };
type Bank = "bunq" | "Revolut" | "DNB";
const HINT: Record<Bank, string> = {
  bunq: "In bunq, try the scan icon on the Home tab. Whether it reads this QR code is not confirmed: if it does not, use the copy buttons.",
  Revolut: "Whether Revolut reads this QR code is not confirmed. If it does not, use the copy buttons and paste into a new transfer.",
  DNB: "DNB needs BankID, so the app cannot pay for you. Copy each field into a new payment in DNB Mobilbank.",
};
type Method = "qr" | "copy" | "link";
const errText = (e: unknown) => { const m = String((e as Error).message ?? e); try { return JSON.parse(m.replace(/^\d+ /, "")).error ?? m; } catch { return m; } };

/** Slide-over to pay a bill by hand: QR code and copy fields for your own bank app. Nothing is sent from here. */
export function PayDrawer({ bill, onClose, onRecorded }: { bill: PayBill; onClose: () => void; onRecorded: () => void }) {
  const [pv, setPv] = useState<Preview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [banks, setBanks] = useState<Bank[]>(["bunq", "Revolut", "DNB"]);
  const [bank, setBank] = useState<Bank>(bill.currency === "NOK" ? "DNB" : "bunq");
  const [qr, setQr] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [orderId, setOrderId] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const nok = bill.currency === "NOK";
  const own: PayDetails = { name: bill.name, amount: bill.amount, iban: bill.payeeIban, reference: bill.payeeReference };
  const [details, setDetails] = useState(own);
  const [text, setText] = useState("");
  const [pasted, setPasted] = useState<(Pasted & { accountChanged: boolean }) | null>(null);
  const recorded = useRef<Method | null>(null); // how this payment was last logged
  const pending = useRef<Promise<string | null>>(Promise.resolve(null)); // the log entry being written, if any
  const latest = useRef(latestOnly()).current;
  const dialog = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const body = { detected: bill.source === "detected", currency: bill.currency, ...details };

  useEffect(() => {
    latest(api<Preview>("/pay/bill-preview", { method: "POST", body: JSON.stringify(body) }), (p) => { setPv(p); setErr(null); }, (e) => { setPv(null); setErr(errText(e)); });
  }, [details]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    api<{ institution_name: string }[]>("/items").then((items) => {
      const found = (["bunq", "Revolut", "DNB"] as Bank[]).filter((b) => items.some((i) => i.institution_name?.toLowerCase().includes(b.toLowerCase())));
      if (found.length) { setBanks(found); setBank((cur) => (found.includes(cur) ? cur : found[0])); }
    }).catch(() => { /* keep all three */ });
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    closeButton.current?.focus();
    const trap = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || !dialog.current) return;
      const focusable = [...dialog.current.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')];
      const first = focusable[0], last = focusable[focusable.length - 1];
      if (!first || !last) return;
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    dialog.current?.addEventListener("keydown", trap);
    return () => { dialog.current?.removeEventListener("keydown", trap); previous?.focus(); };
  }, []);
  useEffect(() => { setQr(null); if (pv?.epc) QRCode.toString(pv.epc, { type: "svg", errorCorrectionLevel: "M", margin: 1 }).then(setQr).catch(() => setQr(null)); }, [pv?.epc]);

  /** Log the payment the first time its details are used. Opening a link is logged even after a copy, because its payment is recognised differently. */
  const record = (method: Method) => {
    const before = recorded.current;
    if (before && (method !== "link" || before === "link")) return;
    recorded.current = method;
    pending.current = api<{ id: string }>("/pay/bill-orders", { method: "POST", body: JSON.stringify({ ...body, billKey: bill.id, method, ...(method === "link" ? { paymentLink: pasted?.link?.url } : {}) }) })
      .then((r) => { setOrderId(r.id); onRecorded(); return r.id; })
      .catch((e) => { recorded.current = before; setErr(`This payment could not be noted: ${errText(e)}`); return null; });
  };
  /** Switch to other details. An entry already logged for the old ones is withdrawn, or it would keep waiting for a payment that never comes. */
  const use = async (next: PayDetails) => {
    const old = recorded.current ? (await pending.current) ?? orderId : null;
    recorded.current = null; setOrderId(null); setDone(false);
    if (old && !done) await api(`/pay/bill-orders/${old}/cancel`, { method: "POST" }).then(onRecorded).catch(() => undefined);
    setDetails(next);
  };
  const fill = (input: string) => {
    const p = nok ? parseNorwegian(input) : parsePayInput(input);
    if (p.error) { setPasted({ ...p, accountChanged: false }); void use(own); return; } // never leave a mix of an earlier paste and the bill
    const a = applyPaste(own, p);
    setPasted({ ...p, accountChanged: a.accountChanged });
    void use(a.details);
  };
  const reset = () => { setText(""); setPasted(null); void use(own); };
  const copy = (key: string, text: string) => { navigator.clipboard.writeText(text).then(() => { setCopied(key); setTimeout(() => setCopied(null), 1500); record("copy"); }).catch(() => setErr("Could not copy")); };
  const Field = ({ id, label, value }: { id: string; label: string; value: string }) => (
    <div className="payfield"><span className="muted small">{label}</span><b>{value}</b>
      <button className="seg" onClick={() => copy(id, id === "account" ? value.replace(/\./g, "") : value)}>{copied === id ? "Copied" : "Copy"}</button></div>);
  const markPaid = async () => { if (orderId) { try { await api(`/pay/bill-orders/${orderId}/paid`, { method: "POST" }); setDone(true); onRecorded(); } catch (e) { setErr(errText(e)); } } };

  const linkOnly = !!pasted?.link && !pasted.iban; // pay through the link only: a QR code to the old account beside it invites paying twice
  const amount = moneyIn(details.amount, bill.currency);
  return (
    <div className="drawerwrap" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <aside ref={dialog} className="drawer" role="dialog" aria-modal="true" aria-label={`Pay ${bill.name}`} aria-describedby="pay-drawer-description">
        <div className="row drawer-head"><h2 className="grow">Pay {bill.name}</h2><button ref={closeButton} className="icon-button" onClick={onClose} aria-label="Close payment drawer">×</button></div>
        <p className="muted small" id="pay-drawer-description">This app cannot send money. It shows what to enter in your own bank app, and notes the bill as paid when your bank shows the payment.</p>
        {err && <p className="bad small">{err}</p>}
        <div className="row" role="group" aria-label="Paying from">
          {banks.map((b) => <button key={b} className={`seg ${bank === b ? "on" : ""}`} aria-pressed={bank === b} onClick={() => setBank(b)}>{b}</button>)}
        </div>
        {(nok || bill.currency === "EUR") && <div className="paypaste">
          <label className="field"><span className="muted small">{nok ? "Paste invoice or eFaktura text" : "Paste invoice or payment link"}</span>
            <textarea rows={3} value={text} placeholder={nok ? "Text with the account number, KID and amount in kr" : "Invoice text, SEPA QR text, or a Tikkie, bunq.me or iDEAL link"} onChange={(e) => setText(e.target.value)}
              onPaste={(e) => { e.preventDefault(); const t = e.clipboardData.getData("text"); setText(t); fill(t); }} /></label>
          <div className="row"><button className="seg" disabled={!text.trim()} onClick={() => fill(text)}>Fill in</button>
            {pasted && <button className="seg" onClick={reset}>Use the bill's own details</button>}</div>
          <div aria-live="polite">
            {pasted?.error && <p className="small bad">{pasted.error} The details below are the bill's own.</p>}
            {pasted && !pasted.error && (pasted.iban || pasted.amount !== null || pasted.reference || pasted.name) && <p className="small good">Filled in from your text. Compare it with the invoice before you pay.</p>}
            {pasted?.notes.map((n) => <p key={n} className="small muted">{n}</p>)}
            {pasted?.accountChanged && <p className="small bad">This is a different account from the one on this bill. Changed account numbers are a common fraud trick: check with the payee first.</p>}
          </div>
          {pasted?.link && <div className="paylink">
            <a className="btn-primary" href={pasted.link.url} target="_blank" rel="noopener noreferrer" onClick={() => record("link")}>Open {pasted.link.provider} link</a>
            <p className="muted small">Opens {new URL(pasted.link.url).hostname} in a new tab and marks this bill as awaiting approval. The link stays on the bill until your bank shows the payment. It is matched on {amount}, so paste the amount too if the link asks for something else.</p></div>}
        </div>}
        {!pv ? !err && <p className="muted small">Loading…</p> : <>
          <p className="payamount">{amount}</p>
          {linkOnly ? <p className="muted small">Pay through the link. To pay by transfer instead, go back to the bill's own details.</p> : <>
          <p className="muted small">{HINT[bank]}</p>
          {pv.warnings.map((w) => <p key={w} className="small bad">{w}</p>)}
          {pv.kind === "eur" && pv.epc && qr && <div>
            <div className="qrbox" dangerouslySetInnerHTML={{ __html: qr }} aria-label="SEPA payment QR code" role="img" />
            <button className="seg" onClick={() => record("qr")} disabled={!!orderId}>{orderId ? "Noted in your payment log" : "I'm paying this now"}</button>
          </div>}
          {pv.kind === "eur" && <>
            <Field id="payee" label="Payee" value={pv.payee} />
            {pv.iban && <Field id="iban" label="IBAN" value={pv.iban.replace(/(.{4})/g, "$1 ").trim()} />}
            <Field id="amount" label="Amount" value={pv.amount.toFixed(2)} />
            {pv.reference && <Field id="ref" label="Reference" value={pv.reference} />}
          </>}
          {pv.kind === "nok" && <>
            <Field id="payee" label="Payee" value={pv.payee} />
            {pv.account && <Field id="account" label={`Account number${pv.accountValid === false ? " (check digit fails)" : ""}`} value={pv.account} />}
            {pv.kid?.value && <Field id="kid" label={`KID${pv.kid.ok ? ` (valid ${pv.kid.method})` : " (no checksum fits)"}`} value={pv.kid.value} />}
            {pv.message && <Field id="msg" label="Message" value={pv.message} />}
            <Field id="amount" label="Amount (NOK)" value={pv.amount.toFixed(2)} />
          </>}
          {pv.kind === "other" && <>
            <Field id="payee" label="Payee" value={pv.payee} />
            {pv.iban && <Field id="iban" label="IBAN" value={pv.iban} />}
            <Field id="amount" label={`Amount (${pv.currency})`} value={pv.amount.toFixed(2)} />
            {pv.reference && <Field id="ref" label="Reference" value={pv.reference} />}
          </>}
          </>}
          {orderId && !done && <div className="row" style={{ marginTop: 12 }}>
            <span className="muted small grow">Waiting for your bank to show the payment.</span>
            <button className="seg" onClick={markPaid}>I paid it</button></div>}
          {done && <p className="good small">Marked as paid.</p>}
        </>}
      </aside>
    </div>
  );
}
