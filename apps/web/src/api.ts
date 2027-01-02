import { shareInFlight } from "./metrics";

const shared = shareInFlight();
// Dev only: token is pasted into localStorage until a real login (IdP) is wired in.
const token = () => localStorage.getItem("st_token") ?? "";
/** Fired when the server rejects the token, so the app can say it once instead of every card failing on its own. */
export const SIGNED_OUT = "st:signed-out";
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!init.method || init.method === "GET") return shared.get(path, () => send<T>(path, init));
  shared.clear();
  try { return await send<T>(path, init); } finally { shared.clear(); }
}
async function send<T>(path: string, init: RequestInit): Promise<T> {
  const r = await fetch(`/api${path}`, {
    ...init,
    headers: { ...(init.body ? { "Content-Type": "application/json" } : {}), Authorization: `Bearer ${token()}`, ...init.headers },
  });
  if (r.status === 401) window.dispatchEvent(new Event(SIGNED_OUT));
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  return r.status === 204 ? (undefined as T) : r.json();
}
