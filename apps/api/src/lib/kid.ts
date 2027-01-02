/** Norwegian KID (payment reference) checks. Pure and without imports: the web app uses this file too, so a typed KID gets the same answer as in the pay drawer. */

const digitsOnly = (s: string) => s.replace(/[\s.\-]/g, "");

/** Luhn-style MOD10 check digit for the digits before the last one. */
export function mod10Check(base: string): number {
  let sum = 0, w = 2;
  for (let i = base.length - 1; i >= 0; i--) {
    const p = Number(base[i]) * w;
    sum += p > 9 ? p - 9 : p;
    w = w === 2 ? 1 : 2;
  }
  return (10 - (sum % 10)) % 10;
}

/** MOD11 check digit with weights 2..7 from the right. Returns null when the remainder gives "-" (no valid digit). */
export function mod11Check(base: string): number | null {
  let sum = 0, w = 2;
  for (let i = base.length - 1; i >= 0; i--) { sum += Number(base[i]) * w; w = w === 7 ? 2 : w + 1; }
  const c = 11 - (sum % 11);
  return c === 11 ? 0 : c === 10 ? null : c;
}

export type KidResult = { ok: boolean; method: "MOD10" | "MOD11" | null; normalized: string | null; note: string };

/**
 * A KID is 2 to 25 digits whose last digit is a MOD10 or MOD11 check digit. Which one is agreed between the company and its
 * bank, and some KIDs have neither, so "no checksum fits" is a warning to look at the bill again, never a block.
 */
export function kidCheck(input: unknown): KidResult {
  if (typeof input !== "string") return { ok: false, method: null, normalized: null, note: "No KID." };
  const kid = digitsOnly(input);
  if (!/^\d{2,25}$/.test(kid)) return { ok: false, method: null, normalized: null, note: "A KID is 2 to 25 digits." };
  // MOD11 has no digit for the value 10: the KID then ends in "-", which is part of it and must be typed in the bank too.
  if (/-\s*$/.test(input)) return mod11Check(kid) === null && kid.length < 25
    ? { ok: true, method: "MOD11", normalized: `${kid}-`, note: "Valid KID (MOD11)." }
    : { ok: false, method: null, normalized: `${kid}-`, note: "No checksum fits this KID. Compare it with the bill before paying." };
  const base = kid.slice(0, -1), last = Number(kid.slice(-1));
  if (mod10Check(base) === last) return { ok: true, method: "MOD10", normalized: kid, note: "Valid KID (MOD10)." };
  if (mod11Check(base) === last) return { ok: true, method: "MOD11", normalized: kid, note: "Valid KID (MOD11)." };
  return { ok: false, method: null, normalized: kid, note: "No checksum fits this KID. Compare it with the bill before paying." };
}

/** The KID in a payment reference: the whole text when it is only digits, or the number after the word "KID". Null when there is none. */
export function extractKid(ref: string | null | undefined): string | null {
  const s = (ref ?? "").trim();
  const m = /^(\d[\d ]*-?)$/.exec(s) ?? /\bKID\b[\s:.]*(\d[\d ]*-?)$/i.exec(s) ?? /\bKID\b[\s:.]*(\d{4,25}-?(?!\d)|\d{2,3}-?(?! ?\d))/i.exec(s);
  return m ? m[1]!.replace(/ /g, "") : null;
}

/** What to say under a reference while it is typed on a NOK bill. Null when it is not a KID at all: a plain message is fine too. */
export function kidHint(reference: string): { ok: boolean; text: string } | null {
  const kid = extractKid(reference);
  if (!kid) return null;
  const r = kidCheck(kid);
  return { ok: r.ok, text: r.note };
}
