/** How a payment was made, from what the bank tells us (transaction code, description, merchant code) and the booking text. */
export type PayKind = "card" | "direct_debit" | "standing_order" | "transfer";

/** Kinds that leave the account without the user doing anything each time. */
export const AUTOMATIC_KINDS: PayKind[] = ["card", "direct_debit", "standing_order"];
export const isAutomaticKind = (k: string | null | undefined): k is PayKind => !!k && (AUTOMATIC_KINDS as string[]).includes(k);

export type PayKindInput = { description?: string | null; code?: string | null; subCode?: string | null; mcc?: string | null; text?: string | null };

// Order matters: a direct debit's text can also say "payment", a standing order "transfer".
const RULES: [PayKind, RegExp][] = [
  ["direct_debit", /direct\s*debit|incasso|\bsepa\s*dd\b|avtalegiro|lastschrift|domicili|pr[eé]l[eè]vement|\b(iddt|esdd|bbdd|rddt)\b/i],
  ["standing_order", /standing\s*order|periodiek|vaste\s*opdracht|st[aå]ende\s*oppdrag|faste\s*betaling|\b(stdo)\b/i],
  ["card", /\bcard\b|\bpos\b|betaalautomaat|apple\s*pay|google\s*pay|kortkj[oø]p|kortbetaling|contactless|maestro|\bv\s*pay\b|mastercard|\bvisa\b|\b(bea|gea)\b[ :]|\bccrd\b|\bcwdl\b|debetkaart|betaalpas/i],
  ["transfer", /overboeking|transfer|sepa\s*credit|\bideal\b|tikkie|\bgiro\b|\bvipps\b|e?faktura|\besct\b|bankoverf[oø]rsel|\bicdt\b/i],
];

export function classifyPayKind(i: PayKindInput): PayKind | null {
  const coded = [i.description, i.code, i.subCode].filter(Boolean).join(" ");
  // The bank's own code is the strongest signal; a merchant category code means a card terminal was involved.
  for (const src of [coded, i.text ?? ""]) {
    if (!src) continue;
    for (const [kind, re] of RULES) if (re.test(src)) return kind;
    if (src === coded && i.mcc && /^\d{4}$/.test(i.mcc)) return "card";
  }
  return i.mcc && /^\d{4}$/.test(i.mcc) ? "card" : null;
}

/** Majority kind across a stream's bookings (ties go to the latest), or null when none of them could be classified. */
export function majorityKind(kinds: (string | null)[]): PayKind | null {
  const n = new Map<string, number>();
  kinds.forEach((k) => { if (k) n.set(k, (n.get(k) ?? 0) + 1); });
  let best: string | null = null, top = 0;
  for (const [k, c] of n) if (c > top || (c === top && kinds.lastIndexOf(k) > kinds.lastIndexOf(best))) { best = k; top = c; }
  return best as PayKind | null;
}

export const PAY_KIND_LABEL: Record<PayKind, string> = { card: "card payment", direct_debit: "direct debit", standing_order: "standing order", transfer: "transfer" };
