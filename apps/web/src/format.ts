// EU accounts: euros by default. Override with VITE_CURRENCY / VITE_LOCALE (e.g. USD / en-US for Plaid sandbox data).
const CURRENCY = (import.meta.env.VITE_CURRENCY as string | undefined) ?? "EUR";
const LOCALE = (import.meta.env.VITE_LOCALE as string | undefined) ?? "nl-NL";
const usd0 = new Intl.NumberFormat(LOCALE, { style: "currency", currency: CURRENCY, maximumFractionDigits: 0 });
const usd2 = new Intl.NumberFormat(LOCALE, { style: "currency", currency: CURRENCY });
export const money = (n: number) => usd0.format(n);
export const money2 = (n: number) => usd2.format(n);
/** PERSONAL_CARE -> "Personal care" */
export const prettyCategory = (c: string) => {
  const s = c.replace(/_/g, " ").toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
};
export const shortDate = (iso: string) =>
  new Date(iso.slice(0, 10) + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" });
