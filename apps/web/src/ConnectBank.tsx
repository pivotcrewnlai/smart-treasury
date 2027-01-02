import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePlaidLink } from "react-plaid-link";
import { api } from "./api";

export type BankItem = { id: string; institution_name: string; provider: string; aspsp_country: string | null };
type Providers = { plaid: boolean; enable_banking: boolean };
type Bank = { name: string; country: string; logo: string | null };
const COUNTRIES: [string, string][] = [["NL", "Netherlands"], ["BE", "Belgium"], ["DE", "Germany"], ["FR", "France"], ["ES", "Spain"], ["IT", "Italy"], ["IE", "Ireland"], ["LT", "Lithuania"], ["FI", "Finland"], ["AT", "Austria"], ["PT", "Portugal"], ["NO", "Norway"]];

/** Connect a bank, or reconnect one (pass `item`). Uses Enable Banking for EU banks and Plaid where configured. */
export function ConnectBank({ item, onDone }: { item?: BankItem; onDone: () => void }) {
  const [providers, setProviders] = useState<Providers | null>(null);
  useEffect(() => { api<Providers>("/providers").then(setProviders).catch(() => setProviders({ plaid: false, enable_banking: false })); }, []);
  if (!providers) return null;
  if (item?.provider === "plaid" || (!item && !providers.enable_banking && providers.plaid)) return <PlaidButton itemId={item?.id} onDone={onDone} />;
  if (!providers.enable_banking) return <span className="muted">No bank connection method is configured on the server.</span>;
  return <EnableBankingConnect item={item} onDone={onDone} />;
}

function EnableBankingConnect({ item, onDone }: { item?: BankItem; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const [country, setCountry] = useState(item?.aspsp_country ?? "NL");
  const [banks, setBanks] = useState<Bank[]>([]);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open || item) return;
    setBanks([]);
    api<Bank[]>(`/eb/banks?country=${country}`).then(setBanks).catch((e) => setErr(String(e.message ?? e)));
  }, [open, country, item]);

  const shown = useMemo(() => banks.filter((b) => b.name.toLowerCase().includes(q.toLowerCase())), [banks, q]);
  const start = async (name: string, c: string) => {
    setBusy(true); setErr(null);
    try {
      // The bank sends the user back to this app with ?code&state, handled by useEbCallback.
      const r = await api<{ url: string }>("/eb/auth", { method: "POST", body: JSON.stringify({ name, country: c, itemId: item?.id }) });
      window.location.assign(r.url);
    } catch (e) { setErr(String((e as Error).message ?? e)); setBusy(false); }
  };

  const close = () => { setOpen(false); requestAnimationFrame(() => trigger.current?.focus()); };
  if (item) return <button className="btn-primary" disabled={busy} onClick={() => start(item.institution_name, item.aspsp_country ?? "NL")}>{busy ? "Opening bank…" : "Reconnect bank"}</button>;
  return (
    <>
      <button ref={trigger} className="btn-primary connect-button" aria-expanded={open} aria-controls="bank-picker" onClick={() => open ? close() : setOpen(true)}>{open ? "Close bank picker" : <><span aria-hidden="true">＋</span>Connect a bank</>}</button>
      {open && (
        <div className="bankpicker" id="bank-picker" role="dialog" aria-labelledby="bank-picker-title" onKeyDown={(e) => { if (e.key === "Escape") close(); }}>
          <div className="bankpicker-head"><div><h2 id="bank-picker-title">Connect a bank</h2><p className="muted small">Choose your country, then your institution.</p></div><button className="icon-button" aria-label="Close bank picker" onClick={close}>×</button></div>
          <div className="bankpicker-filters">
            <label className="field"><span className="muted small">Country</span><select value={country} onChange={(e) => setCountry(e.target.value)} aria-label="Country">
              {COUNTRIES.map(([c, n]) => <option key={c} value={c}>{n}</option>)}
            </select></label>
            <label className="field grow"><span className="muted small">Institution</span><input placeholder="Search banks" aria-label="Search banks" value={q} onChange={(e) => setQ(e.target.value)} autoFocus /></label>
          </div>
          {err && <p className="notice bad small" role="alert">{err}</p>}
          {!banks.length && !err && <p className="muted small bank-loading">Loading institutions…</p>}
          <ul>
            {shown.map((b) => <li key={b.name}><button className="bank-option" disabled={busy} onClick={() => start(b.name, b.country)}><span className="bank-option-mark" aria-hidden="true">{b.name[0]}</span><span className="grow">{b.name}</span><span aria-hidden="true">→</span></button></li>)}
            {banks.length > 0 && shown.length === 0 && <li className="muted small bank-no-results">No bank matches “{q}” in this country.</li>}
          </ul>
          <PasteReturnAddress onDone={onDone} />
        </div>
      )}
    </>
  );
}

/** For when the bank's app opens the return address on another device (e.g. your phone, where "localhost" is the phone):
 *  copy that full address from the phone's browser, paste it here, and the connection finishes on this computer. */
function PasteReturnAddress({ onDone }: { onDone: () => void }) {
  const [text, setText] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const finish = async () => {
    let p: URLSearchParams;
    try { p = new URL(text.trim()).searchParams; } catch { p = new URLSearchParams(text.trim().replace(/^.*\?/, "")); }
    const code = p.get("code"), state = p.get("state");
    if (!code || !state) { setMsg("That address has no code and state. Copy the whole address from the browser's address bar."); return; }
    setMsg("Finishing…");
    try {
      const r = await api<{ accounts: number; synced: boolean }>("/eb/callback", { method: "POST", body: JSON.stringify({ code, state }) });
      setText(""); setMsg(r.synced ? `Connected ${r.accounts} account(s).` : `Connected ${r.accounts} account(s); the first sync failed, see the API log.`); onDone();
    } catch (e) { setMsg(`Could not finish: ${String((e as Error).message ?? e)}`); }
  };
  return (
    <details>
      <summary className="muted">Bank opened the wrong device? Paste the return address</summary>
      <p className="muted">Copy the full address your phone ended up on (starts with https://localhost:5173/?code=…) and paste it here. Do it right away: the bank's code expires within minutes, and the request within 30.</p>
      <div className="row">
        <input className="grow" value={text} onChange={(e) => setText(e.target.value)} placeholder="https://localhost:5173/?code=…&state=…" aria-label="Return address" />
        <button className="btn-primary" disabled={!text.trim()} onClick={finish}>Finish connection</button>
      </div>
      {msg && <p className="muted">{msg}</p>}
    </details>
  );
}

/** Finishes the Enable Banking round trip: the bank redirects back with ?code&state, which we hand to the API once. */
export function useEbCallback(onDone: () => void) {
  const [status, setStatus] = useState<string | null>(null);
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const code = p.get("code"), state = p.get("state"), error = p.get("error");
    if (!code && !error) return;
    window.history.replaceState({}, "", window.location.pathname);
    if (error || !code || !state) { setStatus(`The bank connection was not completed (${p.get("error_description") ?? error ?? "cancelled"}).`); return; }
    setStatus("Finishing bank connection…");
    api<{ accounts: number; synced: boolean }>("/eb/callback", { method: "POST", body: JSON.stringify({ code, state }) })
      .then((r) => { setStatus(r.synced ? `Connected. ${r.accounts} account${r.accounts === 1 ? "" : "s"} found; transactions loaded.` : `Connected ${r.accounts} account${r.accounts === 1 ? "" : "s"}, but the first data sync failed. Check the API log for eb_code, then try again later.`); onDone(); })
      .catch((e) => setStatus(`Could not finish the connection: ${String(e.message ?? e)}`));
  }, [onDone]);
  return status;
}

function PlaidButton({ itemId, onDone }: { itemId?: string; onDone: () => void }) {
  const [linkToken, setLinkToken] = useState<string | null>(null);
  useEffect(() => {
    api<{ link_token: string }>("/link/token", { method: "POST", body: JSON.stringify({ itemId }) })
      .then((r) => setLinkToken(r.link_token)).catch(console.error);
  }, [itemId]);
  const onSuccess = useCallback(async (public_token: string, meta: { institution: { institution_id: string; name: string } | null }) => {
    // public_token is single-use and only ever goes to OUR backend; update mode needs no exchange.
    if (!itemId) await api("/link/exchange", { method: "POST", body: JSON.stringify({ public_token, institution: meta.institution }) });
    onDone();
  }, [itemId, onDone]);
  const { open, ready } = usePlaidLink({ token: linkToken, onSuccess });
  return <button className="btn-primary" disabled={!ready} onClick={() => open()}>{itemId ? "Reconnect bank" : "Connect a bank (US, Plaid)"}</button>;
}
