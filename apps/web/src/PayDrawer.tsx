import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { api } from "./api";
import { moneyIn } from "./format";

export type PayBill = { id: string; source?: "detected" | "manual"; name: string; amount: number; amountBase: number | null; currency: string; payeeIban: string | null; payeeReference: string | null };
type Preview = { kind: "eur" | "nok" | "other"; amount: number; currency: string; payee: string; iban?: string | null; reference?: string | null; epc: string | null;
  account?: string | null; accountValid?: boolean | null; kid?: { value: string | null; ok: boolean; method: string | null } | null; message?: string | null; warnings: string[] };
type Bank = "bunq" | "Revolut" | "DNB";
const HINT: Record<Bank, string> = {
  bunq: "In bunq, try the scan icon on the Home tab. Whether it reads this QR code is not confirmed: if it does not, use the copy buttons.",
  Revolut: "Whether Revolut reads this QR code is not confirmed. If it does not, use the copy buttons and paste into a new transfer.",
  DNB: "DNB needs BankID, so the app cannot pay for you. Copy each field into a new payment in DNB Mobilbank.",
};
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
  const recording = useRef(false);
  const dialog = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const body = { detected: bill.source === "detected", name: bill.name, amount: bill.amount, currency: bill.currency, iban: bill.payeeIban, reference: bill.payeeReference };

  useEffect(() => {
    api<Preview>("/pay/bill-preview", { method: "POST", body: JSON.stringify(body) }).then(setPv).catch((e) => setErr(errText(e)));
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
      const focusable = [...dialog.current.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')];
      const first = focusable[0], last = focusable[focusable.length - 1];
      if (!first || !last) return;
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    dialog.current?.addEventListener("keydown", trap);
    return () => { dialog.current?.removeEventListener("keydown", trap); previous?.focus(); };
  }, []);
  useEffect(() => { if (pv?.epc) QRCode.toString(pv.epc, { type: "svg", errorCorrectionLevel: "M", margin: 1 }).then(setQr).catch(() => setQr(null)); }, [pv?.epc]);

  /** First time the details are shown or copied, write it to the payment log (once per drawer). */
  const record = async (method: "qr" | "copy") => {
    if (recording.current) return;
    recording.current = true;
    try { const r = await api<{ id: string }>("/pay/bill-orders", { method: "POST", body: JSON.stringify({ ...body, billKey: bill.id, method }) }); setOrderId(r.id); onRecorded(); }
    catch (e) { recording.current = false; setErr(errText(e)); }
  };
  const copy = (key: string, text: string) => { navigator.clipboard.writeText(text).then(() => { setCopied(key); setTimeout(() => setCopied(null), 1500); void record("copy"); }).catch(() => setErr("Could not copy")); };
  const Field = ({ id, label, value }: { id: string; label: string; value: string }) => (
    <div className="payfield"><span className="muted small">{label}</span><b>{value}</b>
      <button className="seg" onClick={() => copy(id, id === "account" ? value.replace(/\./g, "") : value)}>{copied === id ? "Copied" : "Copy"}</button></div>);
  const markPaid = async () => { if (orderId) { try { await api(`/pay/bill-orders/${orderId}/paid`, { method: "POST" }); setDone(true); onRecorded(); } catch (e) { setErr(errText(e)); } } };

  const amount = moneyIn(bill.amount, bill.currency);
  return (
    <div className="drawerwrap" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <aside ref={dialog} className="drawer" role="dialog" aria-modal="true" aria-label={`Pay ${bill.name}`} aria-describedby="pay-drawer-description">
        <div className="row drawer-head"><h2 className="grow">Pay {bill.name}</h2><button ref={closeButton} className="icon-button" onClick={onClose} aria-label="Close payment drawer">×</button></div>
        <p className="muted small" id="pay-drawer-description">This app cannot send money. It shows what to enter in your own bank app, and notes the bill as paid when your bank shows the payment.</p>
        {err && <p className="bad small">{err}</p>}
        <div className="row" role="group" aria-label="Paying from">
          {banks.map((b) => <button key={b} className={`seg ${bank === b ? "on" : ""}`} aria-pressed={bank === b} onClick={() => setBank(b)}>{b}</button>)}
        </div>
        {!pv ? <p className="muted small">Loading…</p> : <>
          <p className="payamount">{amount}</p>
          <p className="muted small">{HINT[bank]}</p>
          {pv.warnings.map((w) => <p key={w} className="small bad">{w}</p>)}
          {pv.kind === "eur" && pv.epc && qr && <div>
            <div className="qrbox" dangerouslySetInnerHTML={{ __html: qr }} aria-label="SEPA payment QR code" role="img" />
            <button className="seg" onClick={() => void record("qr")} disabled={!!orderId}>{orderId ? "Noted in your payment log" : "I'm paying this now"}</button>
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
          {orderId && !done && <div className="row" style={{ marginTop: 12 }}>
            <span className="muted small grow">Waiting for your bank to show the payment.</span>
            <button className="seg" onClick={markPaid}>I paid it</button></div>}
          {done && <p className="good small">Marked as paid.</p>}
        </>}
      </aside>
    </div>
  );
}
