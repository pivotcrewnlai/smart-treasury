/** Which payment links may be opened and stored. Pure and without imports: the web app uses this file too, so both sides refuse the same links. */
export type PayLink = { url: string; provider: "Tikkie" | "bunq.me" | "iDEAL" };

const HOSTS: [PayLink["provider"], RegExp][] = [["Tikkie", /^(www\.)?tikkie\.me$/], ["bunq.me", /^(www\.)?bunq\.me$/], ["iDEAL", /^([a-z0-9-]+\.)*ideal\.nl$/]];
/** Only https links on the providers' own domains. Look-alikes, other ports and links with a login part are refused. */
export function payLink(raw: unknown): PayLink | null {
  if (typeof raw !== "string" || raw.length > 500) return null;
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password || u.port || u.pathname === "/") return null;
  const hit = HOSTS.find(([, re]) => re.test(u.hostname));
  return hit ? { provider: hit[0], url: u.href } : null;
}
