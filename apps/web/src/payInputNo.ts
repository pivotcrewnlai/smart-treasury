/** Reads pasted Norwegian invoice or eFaktura text: account number, KID and amount in kroner. Pure, like payInput.ts, and just as careful:
 *  when something is unclear it says so instead of guessing, because the result ends up in a bank transfer. */
import { kidCheck } from "../../api/src/lib/kid";
import { ibanFromNoAccount } from "../../api/src/lib/noAccount";
import { toAmount, validIban, type Pasted } from "./payInput";

const fail = (error: string): Pasted => ({ name: null, iban: null, amount: null, reference: null, link: null, notes: [], error });
const all = (s: string, re: RegExp) => [...s.matchAll(re)];

const MAX = 10_000; // characters: far more than an invoice, and little enough to read at once

// 1 234,50 | 1.234,50 | 1234.50 | 499,- and never part of a longer number, negative (a credit note), or an amount in another currency
const OTHER = "(?:€|\\$|£|EUR|USD|GBP|SEK|DKK)";
const NUM = `(?<![\\d.,\u2212-])(\\d{1,3}(?:[ .]\\d{3})+(?:,\\d{1,2}|,-)?|\\d+(?:[.,]\\d{1,2}|,-)?)(?!\\d|[.,]\\d|[ .]\\d{3}(?!\\d))(?![ \\t]*${OTHER})`;
const amounts = (s: string, re: RegExp) => all(s, re).map((m) => toAmount(m[1]!.replace(/ /g, ""))).filter((n): n is number => n !== null);

function findAmount(text: string): { amount: number | null; unclear: boolean } {
  for (const label of ["å betale|til betaling|amount due", "(?<!mva[- ]?)beløp|\\btotalt?\\b|\\bsum\\b"]) {
    // The number may be a few words further on, or on the line below its label.
    const found = new Set(amounts(text, new RegExp(`(?:${label})(?![ \\t]*(?:eks|uten|før|mva))(?:(?!${OTHER})[^\\d\\n]){0,30}\\n?[ \\t]*(?:kr\\.?|NOK)?[ \\t]*${NUM}`, "gi")));
    if (found.size === 1) return { amount: [...found][0]!, unclear: false };
  }
  const before = amounts(text, new RegExp(`(?:\\bkr\\.?|\\bNOK)[ \\t]*${NUM}`, "gi"));
  const any = new Set(before.length ? before : amounts(text, new RegExp(`${NUM}[ \\t]*(?:kr\\b|NOK\\b)`, "gi")));
  return { amount: any.size === 1 ? [...any][0]! : null, unclear: any.size > 1 };
}

const KID = /\bKID(?:[- ]?(?:nummer|nr\.?))?\)?[ \t]*[:./]?\s*(\d(?: ?\d)*(?:-(?!\d))?)/gi;
/** The KIDs in the text, and the text without them. A KID may be printed in groups, so it can run into the number after it. Only then (it is
 *  followed by decimals or kroner, or is too long to be a KID) is a shorter part tried, and only if exactly one part has a fitting check digit. */
function takeKids(text: string): { kids: string[]; unclear: boolean; rest: string } {
  const kids = new Set<string>();
  let unclear = false;
  const rest = text.replace(KID, (whole: string, run: string, at: number) => {
    const after = text.slice(at + whole.length), start = whole.slice(0, whole.length - run.length);
    const digits = run.replace(/ /g, "");
    if (!/^(?:[.,]\d|,-|[ \t]*(?:kr\b|NOK\b))/i.test(after) && digits.length <= 25) { kids.add(digits); return `${start}¦`; }
    const groups = run.split(" ");
    const fits = groups.map((_, i) => groups.slice(0, i + 1)).slice(0, -1).filter((g) => g.join("").length <= 25 && kidCheck(g.join("")).ok);
    if (fits.length !== 1) { unclear = true; return whole; }
    kids.add(fits[0]!.join(""));
    return `${start}¦ ${groups.slice(fits[0]!.length).join(" ")}`;
  });
  return { kids: [...kids], unclear, rest };
}

const ACC = "(\\d{4}[ .]?\\d{2}[ .]?\\d{5})(?!\\d)";
const LABELLED = new RegExp(`\\b(?:konto(?:nummer|nr\\.?)?|account(?: number| no\\.?)?)[ \\t]*:?\\s*${ACC}`, "gi");
const PAYER = new RegExp(`(?:\\bfra konto|\\bbelast\\w*)[^\\d\\n]*${ACC}`, "gi");
/** Without a label only the grouped form (1234.56.78901) counts: eleven bare digits can be a national identity number, which passes the same check. */
const GROUPED = /(?<![\d.])(\d{4}([ .])\d{2}\2\d{5})(?!\d)/g;
const NO_IBAN = /\bNO\d{2}(?: ?\d{4}){2} ?\d{3}(?!\d)/gi;

const STOP = /[ \t]*(?:[,;|¦]|\bkonto|\bKID\b|\bkr\b|\bNOK\b|\bIBAN\b|\bBIC\b|\borg\.?\s?n|\bforfall|\bfaktura|beløp|å betale|\bdato\b).*$/i;
const clean = (s: string) => s.replace(STOP, "").trim();
const after = (text: string, label: RegExp) => { const m = label.exec(text); return (m && clean(m[1]!)) || null; };

export function parseNorwegian(input: string): Pasted {
  const text = input.normalize("NFC").replace(/\r\n?/g, "\n").replace(/[\u00a0\u202f\u2009]/g, " ").trim();
  if (!text) return fail("Paste an invoice first.");
  if (text.length > MAX) return fail("This text is too long. Paste only the payment part of the invoice.");
  if (/^BCD\b/.test(text)) return fail("This is a SEPA QR code, which is for euro payments only. This bill is in kroner.");

  const k = takeKids(text.replace(/\b\d{1,2}[./]\d{1,2}[./]\d{2,4}\b|\b\d{4}-\d{2}-\d{2}\b/g, " ")); // dates are never an amount or account
  const ibans = k.rest.match(NO_IBAN) ?? [];
  let rest = k.rest.replace(NO_IBAN, "¦").replace(PAYER, "¦");
  const labelled = all(rest, LABELLED).map((m) => m[1]!);
  const accounts = labelled.length ? labelled : all(rest, GROUPED).map((m) => m[1]!);
  const found = new Set([...ibans.map(validIban), ...accounts.map(ibanFromNoAccount)]);
  if (found.has(null)) return fail("The account number does not look right (check digit fails). Compare it with the invoice.");
  if (found.size > 1) return fail("There is more than one account number in this text. Paste only the part with the account to pay.");
  for (const a of accounts) rest = rest.replace(a, "¦");

  const { amount, unclear } = findAmount(rest);
  const invoice = /\bfaktura(?:nummer|nr\.?)[ \t]*:?\s*([A-Z]{0,4}-?\d[\w-]*)/i.exec(rest)?.[1];
  const notes = unclear ? ["Several amounts were found and none is clearly the total, so the bill's amount is used."]
    : amount === null ? ["No amount to pay in kroner was found, so the bill's amount is used."] : [];
  const kidUnclear = k.unclear || k.kids.length > 1;
  if (kidUnclear) notes.push("The KID could not be read for certain. Copy it from the invoice yourself.");
  // "Faktura" stays in front of an invoice number, or the drawer would take the digits for a KID.
  else if (!k.kids.length && /\bKID\b/i.test(rest)) notes.push("The text mentions a KID, but it could not be read. Copy it from the invoice yourself.");
  const reference = kidUnclear ? null : k.kids[0] ?? after(rest, /\bmelding[ \t]*:[ \t]*([^\n]+)/i)?.slice(0, 140) ?? (invoice ? `Faktura ${invoice}` : null);
  const name = after(rest, /(?:\b(?:betalings)?mottaker|\bbetales til|\butsteder)[ \t]*:?[ \t]*([^\n]+)/i)?.slice(0, 70) ?? null;
  const r: Pasted = { name, iban: [...found][0] ?? null, amount, reference, link: null, notes, error: null };
  return r.iban || r.amount !== null || r.reference || unclear || kidUnclear ? r : fail("No account number, KID or amount in kroner found in this text.");
}
