// EU accounts: euros by default. Override with VITE_CURRENCY / VITE_LOCALE (e.g. USD / en-US for Plaid sandbox data).
const CURRENCY = (import.meta.env.VITE_CURRENCY as string | undefined) ?? "EUR";
const LOCALE = (import.meta.env.VITE_LOCALE as string | undefined) ?? "nl-NL";
const usd0 = new Intl.NumberFormat(LOCALE, { style: "currency", currency: CURRENCY, maximumFractionDigits: 0 });
const usd2 = new Intl.NumberFormat(LOCALE, { style: "currency", currency: CURRENCY });
export const money = (n: number) => usd0.format(n);
/** Whole euros for big amounts, cents under 100 so small numbers do not round to nothing. */
export const moneyAuto = (n: number) => (Math.abs(n) < 100 ? usd2 : usd0).format(n);
export const money2 = (n: number) => usd2.format(n);
/** PERSONAL_CARE -> "Personal care" */
export const prettyCategory = (c: string) => {
  const s = c.replace(/_/g, " ").toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
};
export const shortDate = (iso: string) =>
  new Date(iso.slice(0, 10) + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" });
export const moneyIn = (n: number, currency: string | null) =>
  new Intl.NumberFormat(import.meta.env.VITE_LOCALE ?? "nl-NL", { style: "currency", currency: currency ?? "EUR" }).format(n);
/** "just now", "5 min ago", "3 h ago", "2 d ago" */
export const ago = (iso: string | null, now = Date.now()) => {
  if (!iso) return "never";
  const s = Math.max(0, (now - Date.parse(iso)) / 1000);
  return s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 172800 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`;
};
export const inFuture = (iso: string, now = Date.now()) => {
  const m = Math.max(0, (Date.parse(iso) - now) / 60000);
  return m < 90 ? `${Math.round(m)} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`;
};
