// Pure checks of the bills merge logic (no database, no network). Run: npm -w apps/api run test:bills
const { nextOccurrence, occurrences, mergeBills, priceChange, yearlyCost, suggestTopUp, billTotals, priceCheck, priceAlert } = await import("../src/services/billsMerge.js");
import type { Stream, Override } from "../src/services/billsMerge.js";

let failed = 0;
const eq = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`);
  if (!ok) failed++;
};

eq("future date unchanged", nextOccurrence("2027-02-10", "MONTHLY", "2027-01-01"), "2027-02-10");
eq("monthly rolls forward", nextOccurrence("2026-11-15", "MONTHLY", "2027-01-01"), "2027-01-15");
eq("31st clamps in short months, returns to 31st", nextOccurrence("2026-12-31", "MONTHLY", "2027-03-01"), "2027-03-31");
eq("31st clamps to Feb 28", nextOccurrence("2026-12-31", "MONTHLY", "2027-02-01"), "2027-02-28");
eq("annual rolls", nextOccurrence("2025-03-10", "ANNUALLY", "2027-01-01"), "2027-03-10");
eq("weekly hits every occurrence in 30 days", occurrences("2027-01-03", "WEEKLY", "2027-01-01", "2027-01-31"), ["2027-01-03", "2027-01-10", "2027-01-17", "2027-01-24", "2027-01-31"]);

const stream = (key: string, nextDate: string | null, amount = 10): Stream => ({ key, name: key, amount, frequency: "MONTHLY", nextDate, isSubscription: false, currency: "EUR" });
const ov = (o: Partial<Override>): Override => ({ id: "1", streamKey: null, hidden: false, amount: null, nextDate: null, name: null, currency: null, frequency: null, isSubscription: false, ...o });
const T = "2027-01-01";

eq("detected bill passes through", mergeBills([stream("a", "2027-01-10")], [], T).map((b) => [b.id, b.nextDate, b.amount, b.edited]), [["a", "2027-01-10", 10, false]]);
eq("hidden flagged, not dropped", mergeBills([stream("a", "2027-01-10")], [ov({ streamKey: "a", hidden: true })], T)[0]!.hidden, true);
const fixed = mergeBills([stream("a", "2027-01-10")], [ov({ streamKey: "a", amount: 42, nextDate: "2027-01-12" })], T)[0]!;
eq("amount and date overrides win", [fixed.amount, fixed.nextDate, fixed.edited], [42, "2027-01-12", true]);
const late = mergeBills([stream("a", "2026-12-30")], [], T)[0]!;
eq("2 days late is overdue, date kept", [late.overdue, late.nextDate], [true, "2026-12-30"]);
const stale = mergeBills([stream("a", "2026-11-10")], [], T)[0]!;
eq("long-stale guess rolls forward", [stale.overdue, stale.nextDate], [false, "2027-01-10"]);
eq("stream with no date is skipped", mergeBills([stream("a", null)], [], T), []);
const man = mergeBills([], [ov({ id: "9", name: "Rent", amount: 900, frequency: "MONTHLY", nextDate: "2026-12-01", currency: "EUR" })], T)[0]!;
eq("manual bill rolls forward and is flagged manual", [man.id, man.source, man.nextDate], ["manual:9", "manual", "2027-01-01"]);
eq("stream override row alone never creates a bill", mergeBills([], [ov({ streamKey: "gone", amount: 5 })], T), []);

const acc = [{ name: "bunq", base: 50 }, { name: "Revolut", base: 800 }, { name: "Savings", base: 120 }];
eq("top-up from richest spare account", suggestTopUp(300, "bunq", acc, 100, "EUR"), " Moving about 300 EUR from Revolut would cover it.");
eq("no account has spare", suggestTopUp(900, "bunq", acc, 100, "EUR"), " No other account has enough spare to cover it.");

eq("price rise flagged", priceChange(9.99, 11.99), { from: 9.99, to: 11.99 });
eq("4% wobble ignored (FX noise)", priceChange(100, 104), null);
eq("tiny change ignored", priceChange(100, 101), null);
eq("no last amount", priceChange(10, null), null);
eq("yearly cost monthly", yearlyCost(9.99, "MONTHLY"), 119.88);
const up = mergeBills([{ ...stream("a", "2027-01-10", 9.99), lastAmount: 11.99 }], [], T)[0]!;
eq("bill carries price change and yearly cost", [up.priceChange, up.yearlyCost], [{ from: 9.99, to: 11.99 }, 119.88]);

const pay = mergeBills([{ ...stream("a", "2027-01-10"), lastDate: "2026-12-10", payeeIban: "NL91ABNA0417164300", payeeReference: "INV 1" }], [], T)[0]!;
eq("detected bill carries payee and last paid date", [pay.lastPaid, pay.payeeIban, pay.payeeReference], ["2026-12-10", "NL91ABNA0417164300", "INV 1"]);
const typed = mergeBills([{ ...stream("a", "2027-01-10"), payeeIban: "NL91ABNA0417164300" }], [ov({ streamKey: "a", payeeIban: "DE89370400440532013000" })], T)[0]!;
eq("typed IBAN wins over the detected one", typed.payeeIban, "DE89370400440532013000");
eq("manual bill keeps typed payee", mergeBills([], [ov({ id: "9", name: "Rent", amount: 900, frequency: "MONTHLY", nextDate: "2027-02-01", payeeIban: "NL91ABNA0417164300" })], T)[0]!.payeeIban, "NL91ABNA0417164300");

// Automatic payments: only an explicit mark sets `automatic`; the hint covers subscriptions with no payee account and stops once you decide.
const sub = { ...stream("n", "2027-01-10"), isSubscription: true };
const [hint] = mergeBills([sub], [], T);
eq("subscription without IBAN only hints", [hint!.automatic, hint!.looksAutomatic], [false, true]);
eq("no hint when an IBAN is known", mergeBills([{ ...sub, payeeIban: "NL91ABNA0417164300" }], [], T)[0]!.looksAutomatic, false);
eq("marked automatic", mergeBills([sub], [ov({ streamKey: "n", automatic: true })], T).map((b) => [b.automatic, b.looksAutomatic]), [[true, false]]);
eq("'I pay by hand' stops the hint", mergeBills([sub], [ov({ streamKey: "n", automatic: false })], T).map((b) => [b.automatic, b.looksAutomatic]), [[false, false]]);
eq("manual bill can be automatic", mergeBills([], [ov({ id: "9", name: "Gym", amount: 30, frequency: "MONTHLY", nextDate: "2027-02-01", automatic: true })], T)[0]!.automatic, true);

// How a payment was made, and what that means for a bill.
const { classifyPayKind, majorityKind } = await import("../src/lib/payKind.js");
const k = (description: string, extra: object = {}) => classifyPayKind({ description, ...extra });
eq("SEPA direct debit", k("SEPA Direct Debit"), "direct_debit");
eq("Dutch incasso", k("Europese incasso"), "direct_debit");
eq("ISO code ESDD", classifyPayKind({ code: "PMNT-IDDT-ESDD" }), "direct_debit");
eq("standing order", k("Standing order"), "standing_order");
eq("Dutch periodieke overboeking", k("Periodieke overboeking"), "standing_order");
eq("card payment", k("Card payment"), "card");
eq("Apple Pay text", classifyPayKind({ text: "Apple Pay Albert Heijn" }), "card");
eq("ING BEA prefix", classifyPayKind({ text: "BEA NR:XX12 05.01.27 Spotify" }), "card");
eq("Norwegian kortkjøp", k("Kortkjøp"), "card");
eq("merchant code means card", classifyPayKind({ mcc: "5411" }), "card");
eq("iDEAL is a by-hand transfer", k("iDEAL betaling"), "transfer");
eq("plain transfer", k("Overboeking"), "transfer");
eq("unknown stays unknown", k("Payment"), null);
eq("direct debit beats card word in text", classifyPayKind({ description: "SEPA direct debit", text: "card" }), "direct_debit");
eq("majority wins, ignoring unknowns", majorityKind([null, "card", "transfer", "card"]), "card");
eq("tie goes to latest", majorityKind(["card", "transfer"]), "transfer");
eq("nothing known", majorityKind([null, null]), null);

const card = { ...stream("c", "2027-01-10"), payKind: "card" };
const cb = mergeBills([card], [], T)[0]!;
eq("card stream is automatic by itself", [cb.automatic, cb.automaticWhy, cb.looksAutomatic], [true, "card", false]);
eq("transfer stream is by hand", mergeBills([{ ...card, payKind: "transfer" }], [], T)[0]!.automatic, false);
eq("'I pay this' beats the bank's kind", mergeBills([card], [ov({ streamKey: "c", automatic: false })], T)[0]!.automatic, false);
eq("known kind suppresses the no-IBAN hint", mergeBills([{ ...card, isSubscription: true, payKind: "transfer" }], [], T)[0]!.looksAutomatic, false);
eq("marked by you says so", mergeBills([stream("a", "2027-01-10")], [ov({ streamKey: "a", automatic: true })], T)[0]!.automaticWhy, "you");
eq("paid 3 days ago is paidRecently", mergeBills([{ ...stream("p", "2027-02-01"), lastDate: "2026-12-29" }], [], T)[0]!.paidRecently, true);
eq("paid 20 days ago is not", mergeBills([{ ...stream("p", "2027-01-20"), lastDate: "2026-12-12" }], [], T)[0]!.paidRecently, false);
eq("overdue is never paidRecently", mergeBills([{ ...stream("p", "2026-12-30"), lastDate: "2026-12-29" }], [], T)[0]!.paidRecently, false);

// Totals: every visible bill is in exactly one part, and the parts add up to the headline.
const priced = (streams: Stream[], overrides: Override[] = []) => mergeBills(streams, overrides, T).map((b) => ({ ...b, amountBase: b.currency === "XXX" ? null : b.amount }));
const mixed = priced([
  { ...stream("open", "2027-01-20", 62) }, { ...stream("late", "2026-12-30", 145) },
  { ...stream("rent", "2027-01-30", 1100), lastDate: "2026-12-30" }, { ...stream("gym", "2027-01-03", 14), frequency: "WEEKLY", lastDate: "2026-12-27" },
  { ...stream("card", "2027-01-05", 50), payKind: "card" }, { ...stream("cardpaid", "2027-01-30", 7), payKind: "card", lastDate: "2026-12-30" },
  { ...stream("nofx", "2027-01-09", 5), currency: "XXX" }, { ...stream("hid", "2027-01-09", 999) }], [ov({ streamKey: "hid", hidden: true })]);
eq("30 days: open, paid-and-due-again and automatic add up to the total", billTotals(mixed, T, 30), { total: 1434, skipped: 1, open: 207, paidAgain: 1170, automatic: 57 });
eq("7 days counts only what falls in the week", billTotals(mixed, T, 7), { total: 209, skipped: 0, open: 145, paidAgain: 14, automatic: 50 });

// Norway: AvtaleGiro is taken by the bank, eFaktura and KID invoices are paid by hand.
const { streamKind } = await import("../src/lib/payKind.js");
const { bookingKind } = await import("../src/services/payHelpers.js");
const nok = (o: object) => classifyPayKind({ currency: "NOK", ...o });
eq("AvtaleGiro in the text beats a generic transfer code", nok({ code: "PMNT-ICDT", description: "Giro", text: "Fjordkraft AvtaleGiro KID 123456701123453" }), "direct_debit");
eq("'Avtale Giro' with a space", nok({ text: "AVTALE GIRO Telenor" }), "direct_debit");
eq("eFaktura taken by AvtaleGiro is automatic", nok({ text: "eFaktura AvtaleGiro Telenor" }), "direct_debit");
eq("eFaktura is by hand", nok({ text: "eFaktura Hafslund" }), "transfer");
eq("KID invoice is by hand", nok({ text: "Oslo kommune KID: 123456701123453" }), "transfer");
eq("credit-card invoice paid by eFaktura is not a card payment", nok({ text: "eFaktura DNB Visa" }), "transfer");
eq("the bank's card code still means card", nok({ description: "Varekjøp card", text: "Faktura AS" }), "card");
eq("KID rule is for NOK only", classifyPayKind({ currency: "EUR", text: "KID 123456701123453" }), null);

eq("a switch to AvtaleGiro counts from the first automatic payment", streamKind(["transfer", "transfer", "direct_debit"], "NOK"), "direct_debit");
eq("an ended AvtaleGiro is by hand again", streamKind(["direct_debit", "direct_debit", "transfer"], "NOK"), "transfer");
eq("an unreadable latest booking falls back to the majority", streamKind(["direct_debit", "direct_debit", null], "NOK"), "direct_debit");
eq("other currencies keep the majority rule", streamKind(["card", "card", "transfer"], "EUR"), "card");

const row = { label: "Telenor", payee_reference: null as string | null, pay_kind: null as string | null, bank_code: null as string | null };
eq("AvtaleGiro corrects an older stored kind", bookingKind({ ...row, pay_kind: "transfer", payee_reference: "AvtaleGiro Telenor" }, "NOK"), "direct_debit");
eq("stored kind is kept otherwise", bookingKind({ ...row, pay_kind: "direct_debit", payee_reference: "123456701123453" }, "NOK"), "direct_debit");
eq("a bare KID on a NOK account means an invoice", bookingKind({ ...row, payee_reference: "123456701123453" }, "NOK"), "transfer");
eq("the same digits on a EUR account mean nothing", bookingKind({ ...row, payee_reference: "123456701123453" }, "EUR"), null);

const no = { ...stream("no", "2026-12-30", 1200), currency: "NOK", baseAmount: 103.5, lastAmount: 1200, payKind: "direct_debit" };
const ag = mergeBills([no], [], T)[0]!;
eq("AvtaleGiro bill is automatic, says why, and is flagged once past due", [ag.automatic, ag.automaticWhy, ag.overdue], [true, "avtalegiro", true]);
eq("not past due: no flag", mergeBills([{ ...no, nextDate: T }], [], T)[0]!.overdue, false);
eq("NOK bill keeps its own amount and its booked euro value", [ag.amount, ag.currency, ag.baseAmount], [1200, "NOK", 103.5]);
eq("a 3% rise shows on a bill compared in its own currency", mergeBills([{ ...no, lastAmount: 1236 }], [], T)[0]!.priceChange, { from: 1200, to: 1236 });
eq("eFaktura bill stays open and gets no automatic hint", mergeBills([{ ...no, payKind: "transfer", isSubscription: true }], [], T).map((b) => [b.automatic, b.looksAutomatic]), [[false, false]]);
eq("a typed amount drops the booked euro value", mergeBills([no], [ov({ streamKey: "no", amount: 1300, currency: "NOK" })], T).map((b) => [b.amount, b.currency, b.baseAmount]), [[1300, "NOK", null]]);
eq("euro direct debit is not called AvtaleGiro", mergeBills([{ ...stream("d", "2027-01-10"), payKind: "direct_debit" }], [], T)[0]!.automaticWhy, "direct_debit");

// Price increases: the latest payment against the median of the three before it, more than 3%.
const cyc = (...a: number[]) => a.map((amount, i) => ({ date: `2026-${String(i + 1).padStart(2, "0")}-05`, amount }));
eq("rise over the previous three", priceCheck(cyc(10.99, 10.99, 10.99, 12.99)), { prior: 10.99, latest: 12.99, risenSince: "2026-04-05" });
eq("exactly 3% is not a rise", priceCheck(cyc(100, 100, 100, 103))?.risenSince, null);
eq("just over 3% is", priceCheck(cyc(100, 100, 100, 103.01))?.risenSince, "2026-04-05");
eq("a small subscription counts too (0.30 on 2.99)", priceCheck(cyc(2.99, 2.99, 2.99, 3.29))?.risenSince, "2026-04-05");
eq("one odd payment does not move the median", priceCheck(cyc(10, 0.01, 10, 10))?.risenSince, null);
eq("only the previous three count, not older prices", priceCheck(cyc(5, 5, 5, 10, 10, 10, 10)), { prior: 10, latest: 10, risenSince: null });
eq("the second payment at the new price is the same rise", priceCheck(cyc(10, 10, 10, 12, 12)), { prior: 10, latest: 12, risenSince: "2026-04-05" });
eq("a price drop is not a rise", priceCheck(cyc(10, 10, 10, 8)), { prior: 10, latest: 8, risenSince: null });
eq("fewer than three earlier payments: no opinion", priceCheck(cyc(10, 10, 12)), null);

const hike = { key: "eb:x", name: "Spotify", frequency: "MONTHLY", prior: 10.99, latest: 12.99, currency: "EUR", since: "2026-04-05" };
eq("price alert shows old, new and yearly cost", priceAlert(hike), { title: "Price increase: Spotify", body: "Was 10.99 EUR, now 12.99 EUR (+18%). That is about 24.00 EUR more a year.", dedupeKey: "price:eb:x:2026-04-05:12.99" });
eq("weekly bills count 52 times a year", /about 52\.00 NOK more/.test(priceAlert({ ...hike, frequency: "WEEKLY", prior: 10, latest: 11, currency: "NOK" }).body), true);
eq("unknown rhythm: no yearly figure rather than zero", priceAlert({ ...hike, frequency: "UNKNOWN" }).body, "Was 10.99 EUR, now 12.99 EUR (+18%).");

const base = { ...stream("p", "2027-01-10", 10), lastAmount: 10.4 };
eq("the bill's flag follows the same rule as the alert", mergeBills([{ ...base, price: { prior: 10, latest: 10.4 } }], [], T)[0]!.priceChange, { from: 10, to: 10.4 });
eq("a price that has settled is no longer flagged", mergeBills([{ ...base, amount: 5, price: { prior: 10.4, latest: 10.4 } }], [], T)[0]!.priceChange, null);
eq("a bill priced in another currency is shown in the bill's own", mergeBills([{ ...base, lastAmount: 9, price: { prior: 10, latest: 12 } }], [], T)[0]!.priceChange, { from: 7.5, to: 9 });

const risen = { ...base, price: { prior: 10, latest: 10.4 } };
eq("a bill marked as varying shows no price change", mergeBills([risen], [ov({ streamKey: "p", variableAmount: true })], T).map((b) => [b.variableAmount, b.priceChange]), [[true, null]]);
eq("also with little history", mergeBills([{ ...base, lastAmount: 15 }], [ov({ streamKey: "p", variableAmount: true })], T)[0]!.priceChange, null);
eq("unmarked bills are not varying", mergeBills([risen], [ov({ streamKey: "p" })], T).map((b) => [b.variableAmount, b.priceChange?.to]), [[false, 10.4]]);

eq("a bare two-digit number is too weak a sign of an invoice", bookingKind({ ...row, payee_reference: "18" }, "NOK"), null);
eq("a labelled short KID is one", bookingKind({ ...row, payee_reference: "KID 18" }, "NOK"), "transfer");

if (failed) { console.error(`${failed} failed`); process.exit(1); }
