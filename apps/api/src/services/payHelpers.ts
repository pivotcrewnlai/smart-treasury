/** Pure helpers for paying a bill by hand: Norwegian KID and account checks, SEPA (EPC) QR payload, and matching a seen payment to an order. No database, no network. */
import { normalizeIban } from "./paymentRules.js";
import { extractKid, kidCheck } from "../lib/kid.js";
import { classifyPayKind, isAvtaleGiro, type PayKind } from "../lib/payKind.js";

export { extractKid, kidCheck, mod10Check, mod11Check, type KidResult } from "../lib/kid.js";

const digitsOnly = (s: string) => s.replace(/[\s.\-]/g, "");

/** How one booking was paid. Re-reads the text so rows stored before the Norwegian rules are corrected too. */
export function bookingKind(r: { label: string; payee_reference: string | null; pay_kind: string | null; bank_code: string | null }, currency: string | null): PayKind | null {
  const text = `${r.label} ${r.payee_reference ?? ""}`;
  if (currency === "NOK" && isAvtaleGiro(`${text} ${r.bank_code ?? ""}`)) return "direct_debit";
  const kind = (r.pay_kind as PayKind | null) ?? classifyPayKind({ text, currency });
  const kid = currency === "NOK" ? extractKid(r.payee_reference) : null;
  // Two or three bare digits pass a checksum too easily to call it an invoice; with the word KID in front they count.
  return kind ?? (kid && (kid.length >= 4 || /\bKID\b/i.test(r.payee_reference ?? "")) && kidCheck(kid).ok ? "transfer" : null);
}

/** Norwegian account number: 11 digits, the last is a MOD11 check (weights 5,4,3,2,7,6,5,4,3,2 on the first ten). */
export function noAccountValid(input: unknown): boolean {
  if (typeof input !== "string") return false;
  const n = digitsOnly(input);
  if (!/^\d{11}$/.test(n)) return false;
  const w = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const sum = w.reduce((a, x, i) => a + x * Number(n[i]), 0);
  const c = 11 - (sum % 11);
  return (c === 11 ? 0 : c) === Number(n[10]) && c !== 10;
}

/** XXXX.XX.XXXXX, or null when the input is not 11 digits. */
export function formatNoAccount(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const n = digitsOnly(input);
  return /^\d{11}$/.test(n) ? `${n.slice(0, 4)}.${n.slice(4, 6)}.${n.slice(6)}` : null;
}

/** A Norwegian IBAN (NO + 2 check + 11-digit account) carries the account number in its last 11 digits. */
export function noAccountFromIban(iban: unknown): string | null {
  const x = normalizeIban(iban);
  return x && x.startsWith("NO") && x.length === 15 ? x.slice(4) : null;
}

/** The IBAN of a Norwegian account number, since invoices there print only the 11 digits. Null when the number's check digit fails. */
export function ibanFromNoAccount(input: unknown): string | null {
  if (!noAccountValid(input)) return null;
  const n = digitsOnly(input as string);
  return `NO${String(98n - (BigInt(`${n}232400`) % 97n)).padStart(2, "0")}${n}`; // N=23, O=24, check digits 00
}

const cut = (s: string, n: number) => Array.from(s.replace(/[\r\n]+/g, " ").trim()).slice(0, n).join("");

/**
 * EPC069-12 "SEPA credit transfer QR": 12 lines, UTF-8, version 002 (BIC optional), EUR only, amount 0.01 to 999999999.99.
 * Returns null when the data cannot be put in the code (no valid IBAN, not EUR, bad amount, empty name).
 */
export function epcPayload(p: { name: string; iban: unknown; amount: number; currency: string; reference?: string | null }): string | null {
  const iban = normalizeIban(p.iban), name = cut(p.name ?? "", 70);
  if (!iban || !name || p.currency !== "EUR") return null;
  if (!Number.isFinite(p.amount) || p.amount < 0.01 || p.amount > 999999999.99 || Math.abs(p.amount * 100 - Math.round(p.amount * 100)) > 1e-6) return null;
  const ref = cut(p.reference ?? "", 140);
  return ["BCD", "002", "1", "SCT", "", name, iban, `EUR${p.amount.toFixed(2)}`, "", "", ref, ""].join("\n").replace(/\n$/, "");
}

const REQUEST = /\btikkie\b|betaalverzoek|\bbunq\.me\b/i, PROCESSOR = /\bideal\b|\bwero\b|\bmollie\b|\badyen\b|\bbuckaroo\b|\bpay\.nl\b/i;
export type OpenOrder = { id: string; amount: number; currency: string; payeeIban: string | null; payeeName: string | null; reference: string | null; createdAt: Date;
  /** "link" when a payment link was opened. */ method?: string | null };
export type SeenTxn = { id: string; date: string; amount: number; baseCurrency: string; originalAmount: number | null; originalCurrency: string | null; payeeIban: string | null; payeeReference: string | null; name: string;
  bankCode?: string | null; isTransfer?: boolean };
const norm = (s: string | null) => (s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

/**
 * Find the outgoing payment that settles an order. The amount must match exactly (in the order's currency, using the original
 * amount when the bank converted it), the date must be from the day before the order to 14 days after, and the payee must be
 * recognised by IBAN, reference or name. A payment link goes through a processor, so neither shows up at the bank: there, a payment that
 * names such a processor counts, but only when exactly one fits. Returns the transaction and how sure the match is.
 */
export function findMatch(o: OpenOrder, txns: SeenTxn[]): { txn: SeenTxn; by: "iban" | "reference" | "name" | "link" } | null {
  const lo = o.createdAt.getTime() - 864e5, hi = o.createdAt.getTime() + 14 * 864e5;
  const all = txns.filter((t) => {
    const d = Date.parse(`${t.date}T12:00:00Z`);
    if (d < lo - 12 * 36e5 || d > hi) return false;
    const amt = t.originalCurrency === o.currency && t.originalAmount !== null ? t.originalAmount : t.baseCurrency === o.currency ? t.amount : null;
    return amt !== null && Math.abs(amt - o.amount) < 0.005;
  });
  const cand = all.filter((t) => !t.isTransfer);
  const oi = norm(o.payeeIban), orf = norm(o.reference), on = norm(o.payeeName);
  for (const t of cand) if (oi && norm(t.payeeIban) === oi) return { txn: t, by: "iban" };
  for (const t of cand) if (orf.length >= 4 && norm(t.payeeReference).includes(orf)) return { txn: t, by: "reference" };
  for (const t of cand) if (on.length >= 4 && (norm(t.name).includes(on) || on.includes(norm(t.name)) && norm(t.name).length >= 4)) return { txn: t, by: "name" };
  if (o.method === "link") {
    const seen = (t: SeenTxn) => `${t.name} ${t.payeeReference ?? ""} ${t.bankCode ?? ""}`;
    // Tikkies are filed as transfers, so look at those too; other transfers are moves between own accounts.
    const hits = all.filter((t) => REQUEST.test(seen(t)) || (!t.isTransfer && PROCESSOR.test(seen(t))));
    if (hits.length === 1) return { txn: hits[0]!, by: "link" };
  }
  return null;
}

/**
 * The payee account for a recurring bill must come from bookings that really are that bill: same amount as usual (within 5% or 0.50).
 * A booking with another amount, such as a 0.01 iDEAL account check through a payment processor, can carry an IBAN that is not
 * where the bill is paid, and sending a transfer there would be a mistake. Returns the latest matching booking, or null.
 */
export function pickPayeeBooking<T extends { amount: number; payee_iban: string | null }>(rows: T[], usualAmount: number): T | null {
  const tol = Math.max(0.5, usualAmount * 0.05);
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]!;
    if (r.payee_iban && Math.abs(Math.abs(r.amount) - usualAmount) <= tol) return r;
  }
  return null;
}
