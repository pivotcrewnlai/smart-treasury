/** Pure payment safety rules (no database). Everything that decides whether a payment may be prepared lives here. */

/** Hard ceilings in code: limits a user sets can never exceed these. Raising them needs a code change and a reviewed merge. */
export const HARD_MAX_PER_PAYMENT = 1000;
export const HARD_MAX_PER_DAY = 2000;
export const PAYEE_COOLING_OFF_HOURS = 24;
export const DRAFT_TTL_MINUTES = 10;

export type Settings = { enabled: boolean; maxPerPayment: number; maxPerDay: number };
export type PayeeRow = { usableAfter: Date };

/** IBAN with its mod-97 check digits: catches typos before anything is sent. Returns the normalised IBAN or null. */
export function normalizeIban(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const x = v.replace(/\s/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(x)) return null;
  const moved = x.slice(4) + x.slice(0, 4);
  let rem = 0;
  for (const ch of moved) rem = Number(String(rem) + String(parseInt(ch, 36))) % 97;
  return rem === 1 ? x : null;
}

export type Check = { ok: true } | { ok: false; reason: string };

export function checkPayment(p: {
  globalEnabled: boolean; settings: Settings | null; payee: PayeeRow | null; amount: unknown; currency: string; baseCurrency: string;
  reference: unknown; alreadyToday: number; now: Date;
}): Check {
  if (!p.globalEnabled) return { ok: false, reason: "Payments are switched off on this server (PAYMENTS_ENABLED)." };
  if (!p.settings?.enabled) return { ok: false, reason: "Payments are switched off in your settings." };
  if (!p.payee) return { ok: false, reason: "Unknown payee. Payments only go to payees on your saved list." };
  if (p.payee.usableAfter > p.now) return { ok: false, reason: "This payee was added recently and cannot be paid yet (24-hour cooling-off)." };
  if (p.currency !== p.baseCurrency) return { ok: false, reason: `Only ${p.baseCurrency} payments are supported.` };
  const a = p.amount;
  if (typeof a !== "number" || !Number.isFinite(a) || a <= 0 || Math.abs(a * 100 - Math.round(a * 100)) > 1e-6)
    return { ok: false, reason: "Amount must be a positive number with at most 2 decimals." };
  const perPayment = Math.min(p.settings.maxPerPayment, HARD_MAX_PER_PAYMENT), perDay = Math.min(p.settings.maxPerDay, HARD_MAX_PER_DAY);
  if (a > perPayment) return { ok: false, reason: `Above the per-payment limit of ${perPayment}.` };
  if (p.alreadyToday + a > perDay + 1e-9) return { ok: false, reason: `Would go above the daily limit of ${perDay} (already ${p.alreadyToday.toFixed(2)} today).` };
  if (p.reference != null && (typeof p.reference !== "string" || p.reference.length > 140)) return { ok: false, reason: "Reference must be text of at most 140 characters." };
  return { ok: true };
}

/** The confirm step must repeat the amount and the last 4 characters of the IBAN, so it cannot be clicked through by accident. */
export function confirmMatches(draft: { amount: number; iban: string }, body: { amount?: unknown; ibanLast4?: unknown }): boolean {
  return typeof body.amount === "number" && Math.abs(body.amount - draft.amount) < 1e-9
    && typeof body.ibanLast4 === "string" && body.ibanLast4.replace(/\s/g, "").toUpperCase() === draft.iban.slice(-4);
}
