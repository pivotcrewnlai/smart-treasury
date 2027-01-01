import { useCallback, useEffect, useState } from "react";
import { usePlaidLink } from "react-plaid-link";
import { api } from "./api";

/** Opens Plaid Link. Pass itemId to open update mode (re-authentication). */
export function ConnectBank({ itemId, onDone }: { itemId?: string; onDone: () => void }) {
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
  return <button disabled={!ready} onClick={() => open()}>{itemId ? "Reconnect bank" : "Connect a bank"}</button>;
}
