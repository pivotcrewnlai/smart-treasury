/** Reads a pasted invoice, SEPA QR text or payment link into payment details. Pure: runs in the browser, and nothing pasted leaves it from here.
 *  When something is unclear (two accounts, several amounts) it says so instead of guessing, because the result ends up in a bank transfer. */

export type PayLink = { url: string; provider: "Tikkie" | "bunq.me" | "iDEAL" };
export type Pasted = { name: string | null; iban: string | null; amount: number | null; reference: string | null; link: PayLink | null; notes: string[]; error: string | null };
export type PayDetails = { name: string; amount: number; iban: string | null; reference: string | null };

const EMPTY: Pasted = { name: null, iban: null, amount: null, reference: null, link: null, notes: [], error: null };
const fail = (error: string): Pasted => ({ ...EMPTY, notes: [], error });

/** Normalised IBAN when its check digits fit (and, for the Netherlands, its length), else null. */
export function validIban(v: string): string | null {
  const x = v.replace(/[\s.]/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(x) || (x.startsWith("NL") && !/^NL\d{2}[A-Z]{4}\d{10}$/.test(x))) return null;
  let rem = 0;
  for (const ch of x.slice(4) + x.slice(0, 4)) rem = Number(String(rem) + String(parseInt(ch, 36))) % 97;
  return rem === 1 ? x : null;
}

/** EPC069-12: fixed lines. 5 name, 6 IBAN, 7 amount (optional), 9 structured or 10 free-text reference. */
function parseEpc(text: string): Pasted {
  const l = text.split(/\r\n|\r|\n/).map((x) => x.trim());
  if (l[0] !== "BCD" || l.length < 7 || !/^00[12]$/.test(l[1]!) || l[3] !== "SCT") return fail("This looks like a SEPA QR code, but it is incomplete. Paste the whole text, including its line breaks.");
  const iban = validIban(l[6]!);
  if (!iban) return fail("The IBAN in this QR code is not valid. Do not pay it; check the invoice.");
  const amt = l[7] ?? "", m = /^EUR(\d{1,9}(?:\.\d{1,2})?)$/.exec(amt);
  if (amt && (!m || Number(m[1]) < 0.01)) return fail("The amount in this QR code is not a valid euro amount.");
  return { ...EMPTY, notes: m ? [] : ["The code has no amount, so the bill's amount is used."], name: l[5]!.slice(0, 70) || null, iban, amount: m ? Number(m[1]) : null, reference: (l[9] || l[10] || "").slice(0, 140) || null };
}

const HOSTS: [PayLink["provider"], RegExp][] = [["Tikkie", /^(www\.)?tikkie\.me$/], ["bunq.me", /^(www\.)?bunq\.me$/], ["iDEAL", /^([a-z0-9-]+\.)*ideal\.nl$/]];
/** Only https links on the providers' own domains. Look-alikes, other ports and links with a login part are refused. */
function payLink(raw: string): PayLink | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password || u.port || u.pathname === "/") return null;
  const hit = HOSTS.find(([, re]) => re.test(u.hostname));
  return hit ? { provider: hit[0], url: u.href } : null;
}
const BARE = /^(?:www\.)?(?:tikkie\.me|bunq\.me|(?:[a-z0-9-]+\.)*ideal\.nl)\//i;
function urlsIn(text: string): string[] {
  return text.split(/\s+/).flatMap((w) => {
    const t = w.replace(/^[<("'[]+/, "").replace(/[>)"'\].,;!]+$/, "");
    const i = t.search(/https?:\/\//i);
    return i >= 0 ? [t.slice(i)] : BARE.test(t) ? [`https://${t}`] : [];
  });
}

/** "1.234,56", "1,234.56", "1.250", "25,-" */
function toAmount(s: string): number | null {
  let x = s.replace(/,-$/, "").replace(/[.,]+$/, "");
  if (/^\d{1,3}([.,]\d{3})+$/.test(x)) x = x.replace(/[.,]/g, "");
  else { const i = Math.max(x.lastIndexOf("."), x.lastIndexOf(",")); if (i >= 0) x = `${x.slice(0, i).replace(/[.,]/g, "")}.${x.slice(i + 1)}`; }
  return /^\d{1,9}(\.\d{1,2})?$/.test(x) && Number(x) > 0 ? Number(x) : null;
}
const NUM = "(\\d[\\d.,]*-?)";
function amountsIn(s: string): number[] {
  const all = (re: RegExp) => [...s.matchAll(re)].map((m) => toAmount(m[1]!)).filter((n): n is number => n !== null);
  const before = all(new RegExp(`(?:€|\\bEUR\\b)[ \\t]*${NUM}`, "gi"));
  return [...new Set(before.length ? before : all(new RegExp(`${NUM}[ \\t]*(?:€|\\bEUR(?:O)?\\b)`, "gi")))];
}
function findAmount(text: string): { amount: number | null; unclear: boolean } {
  const lines = text.split("\n");
  for (const label of [/te betalen|te voldoen|openstaand|amount due/i, /\btotaal|\btotal\b/i]) {
    const found = new Set(lines.filter((l) => label.test(l) && !/\bexcl|\bsub-?tota/i.test(l)).flatMap((l) => {
      const a = amountsIn(l);
      return a.length ? a : [...l.matchAll(/(\d[\d.,]*[.,]\d{2})(?!\d)/g)].map((m) => toAmount(m[1]!)).filter((n): n is number => n !== null);
    }));
    if (found.size === 1) return { amount: [...found][0]!, unclear: false };
  }
  const all = amountsIn(text);
  return { amount: all.length === 1 ? all[0]! : null, unclear: all.length > 1 };
}

// Where a value on a shared line ends: the next label, amount, account (shown as ¦ after the IBAN is taken out) or link.
const STOP = /[ \t]*(?:[,;|¦€]|\bEUR\b|\bIBAN\b|\bBIC\b|\bt\.?n\.?v\b|\bten name van\b|\bbedrag\b|\bte betalen\b|\btotaal\b|\bo\.?v\.?v\b|\b(?:betalings)?kenmerk\b|\bfactuur|\bhttps?:).*$/i;
const clean = (s: string) => s.replace(STOP, "").trim();
const REFS: [RegExp, boolean][] = [ // [label, value must contain a digit]: keeps prose such as "vermeld het kenmerk bij uw betaling" out
  [/\bbetalingskenmerk[ \t]*:?\s*([^\n]+)/gi, true], [/\bkenmerk[ \t]*:?\s*([^\n]+)/gi, true], [/\b(?:referentie|reference)(?:nummer)?[ \t]*:?\s*([^\n]+)/gi, true],
  [/(?:\bo\.?v\.?v\.?|\bonder vermelding van|\bomschrijving)[ \t]*:?[ \t]*([^\n]+)/gi, false], [/\b(?:factuur(?:nummer|nr\.?)|invoice (?:number|no\.?))[ \t]*:?\s*([^\n]+)/gi, true]];
function findReference(text: string): string | null {
  for (const [re, digit] of REFS) for (const m of text.matchAll(re)) {
    const v = clean(m[1]!);
    if (v && (!digit || /\d/.test(v))) return v.slice(0, 140);
  }
  return null;
}
function findName(text: string): string | null {
  const m = /(?:\bt\.?n\.?v\.?(?=[\s:])|\bten name van|\bbegunstigde|\bontvanger|\brekeninghouder)[ \t]*:?[ \t]*([^\n]+)/i.exec(text);
  return (m && clean(m[1]!).slice(0, 70)) || null;
}

export function parsePayInput(input: string): Pasted {
  const text = input.replace(/\r\n?/g, "\n").replace(/\u00a0/g, " ").trim();
  if (!text) return fail("Paste an invoice, a SEPA QR text or a payment link first.");
  if (/^BCD\b/.test(text)) return parseEpc(text);

  const urls = urlsIn(text);
  const link = urls.map(payLink).find((x) => x) ?? null;
  const plain = text.split(/\s*\n\s*/).map((l) => l.replace(/\S*https?:\/\/\S+/gi, " ")).join("\n"); // numbers inside links are not invoice data
  const NL = /\bNL\d{2}[ .]?[A-Z]{4}(?:[ .]?\d){10}(?!\d)/gi;
  const found = plain.match(NL) ?? [];
  const ibans = new Set(found.map(validIban));
  if (ibans.has(null) || (!found.length && /\bNL\d{2}[ .]?[A-Z]{4}[ .]?\d/i.test(plain))) return fail("The IBAN does not look right (check digits fail). Compare it with the invoice.");
  if (ibans.size > 1) return fail("There is more than one IBAN in this text. Paste only the part with the account to pay.");
  const rest = plain.replace(NL, " ¦ ");
  const { amount, unclear } = findAmount(rest);
  const r: Pasted = { name: findName(rest), iban: [...ibans][0] ?? null, amount, reference: findReference(rest), link, error: null,
    notes: unclear ? ["Several amounts were found and none is clearly the total, so the bill's amount is used."] : [] };
  if (r.iban || r.link || r.amount !== null || r.reference) return r;
  return fail(urls.length ? "This link is not on tikkie.me, bunq.me or ideal.nl, so it is not opened from here. Check who sent it." : "No IBAN, amount, reference or payment link found in this text.");
}

/** Pasted details over the bill's own. An old reference is not carried over to a newly pasted account. */
export function applyPaste(bill: PayDetails, p: Pasted): { details: PayDetails; accountChanged: boolean } {
  const details: PayDetails = { name: p.name ?? bill.name, amount: p.amount ?? bill.amount, iban: p.iban ?? bill.iban, reference: p.reference ?? (p.iban ? null : bill.reference) };
  return { details, accountChanged: !!p.iban && !!bill.iban && p.iban !== bill.iban.replace(/\s/g, "").toUpperCase() };
}
