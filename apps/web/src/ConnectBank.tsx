import { useCallback, useEffect, useMemo, useState } from "react";
import { usePlaidLink } from "react-plaid-link";
import { api } from "./api";

export type BankItem = { id: string; institution_name: string; provider: string; aspsp_country: string | null };
type Providers = { plaid: boolean; enable_banking: boolean };
type Bank = { name: string; country: string; logo: string | null };
const COUNTRIES: [string, string][] = [["NL", "Netherlands"], ["BE", "Belgium"], ["DE", "Germany"], ["FR", "France"], ["ES", "Spain"], ["IT", "Italy"], ["IE", "Ireland"], ["LT", "Lithuania"], ["FI", "Finland"], ["AT", "Austria"], ["PT", "Portugal"]];

/** Connect a bank, or reconnect one (pass `item`). Uses Enable Banking for EU banks and Plaid where configured. */
export function ConnectBank({ item, onDone }: { item?: BankItem; onDone: () => void }) {
  const [providers, setProviders] = useState<Providers | null>(null);
  useEffect(() => { api<Providers>("/providers").then(setProviders).catch(() => setProviders({ plaid: false, enable_banking: false })); }, []);
  if (!providers) return null;
  if (item?.provider === "plaid" || (!item && !providers.enable_banking && providers.plaid)) return <PlaidButton itemId={item?.id} onDone={onDone} />;
  if (!providers.enable_banking) return <span className="muted">No bank connection method is configured on the server.</span>;
  return <EnableBankingConnect item={item} />;
}

function EnableBankingConnect({ item }: { item?: BankItem }) {
  const [open, setOpen] = useState(false);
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

  if (item) return <button disabled={busy} onClick={() => start(item.institution_name, item.aspsp_country ?? "NL")}>{busy ? "Opening bank…" : "Reconnect bank"}</button>;
  return (
    <>
      <button onClick={() => setOpen((o) => !o)}>{open ? "Cancel" : "Connect a bank"}</button>
      {open && (
        <div className="bankpicker" role="dialog" aria-label="Choose your bank">
          <div className="row">
            <select value={country} onChange={(e) => setCountry(e.target.value)} aria-label="Country">
              {COUNTRIES.map(([c, n]) => <option key={c} value={c}>{n}</option>)}
            </select>
            <input className="grow" placeholder="Search banks (bunq, Revolut…)" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
          </div>
          {err && <p className="bad">{err}</p>}
          <ul>
            {shown.map((b) => <li key={b.name}><button className="seg" disabled={busy} onClick={() => start(b.name, b.country)}>{b.name}</button></li>)}
            {banks.length > 0 && shown.length === 0 && <li className="muted">No bank matches “{q}” in this country.</li>}
          </ul>
        </div>
      )}
    </>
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
  return <button disabled={!ready} onClick={() => open()}>{itemId ? "Reconnect bank" : "Connect a bank (US, Plaid)"}</button>;
}
