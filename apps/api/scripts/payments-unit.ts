// Pure checks of the payment safety rules (no database, no network). Run: npm -w apps/api run test:payments
import { checkPayment, confirmMatches, normalizeIban, HARD_MAX_PER_PAYMENT } from "../src/services/paymentRules.js";

let failed = 0;
const eq = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`);
  if (!ok) failed++;
};
const now = new Date("2027-01-02T12:00:00Z");
const settings = { enabled: true, maxPerPayment: 250, maxPerDay: 500 };
const base = { globalEnabled: true, settings, payee: { usableAfter: new Date("2027-01-01T00:00:00Z") }, amount: 100, currency: "EUR", baseCurrency: "EUR", reference: "INV 1", alreadyToday: 0, now };
const reason = (o: object) => { const r = checkPayment({ ...base, ...o }); return r.ok ? "ok" : r.reason; };

eq("valid IBAN accepted and normalised", normalizeIban("nl91 abna 0417 1643 00"), "NL91ABNA0417164300");
eq("IBAN with a typo rejected", normalizeIban("NL91ABNA0417164301"), null);
eq("garbage IBAN rejected", normalizeIban("hello"), null);
eq("a normal payment passes", reason({}), "ok");
eq("server switch off blocks", /switched off on this server/.test(reason({ globalEnabled: false })), true);
eq("user switch off blocks", /switched off in your settings/.test(reason({ settings: { ...settings, enabled: false } })), true);
eq("no settings row means off", /settings/.test(reason({ settings: null })), true);
eq("unknown payee blocks", /Unknown payee/.test(reason({ payee: null })), true);
eq("new payee blocked during cooling-off", /cooling-off/.test(reason({ payee: { usableAfter: new Date("2027-01-03T00:00:00Z") } })), true);
eq("other currency blocked", /Only EUR/.test(reason({ currency: "NOK" })), true);
eq("zero, negative, NaN and 3 decimals blocked", [0, -5, NaN, 10.123].map((a) => reason({ amount: a }) === "ok"), [false, false, false, false]);
eq("string amount blocked", reason({ amount: "100" }) === "ok", false);
eq("per-payment limit", /per-payment limit of 250/.test(reason({ amount: 250.01 })), true);
eq("exactly the limit passes", reason({ amount: 250 }), "ok");
eq("daily limit counts what is already used", /daily limit of 500/.test(reason({ amount: 100, alreadyToday: 450 })), true);
eq("user limits cannot exceed the hard ceiling", /per-payment limit of 1000/.test(reason({ settings: { ...settings, maxPerPayment: 99999 }, amount: HARD_MAX_PER_PAYMENT + 1 })), true);
eq("long reference blocked", reason({ reference: "x".repeat(141) }) === "ok", false);
eq("confirm needs the same amount and IBAN tail", [
  confirmMatches({ amount: 100, iban: "NL91ABNA0417164300" }, { amount: 100, ibanLast4: "4300" }),
  confirmMatches({ amount: 100, iban: "NL91ABNA0417164300" }, { amount: 101, ibanLast4: "4300" }),
  confirmMatches({ amount: 100, iban: "NL91ABNA0417164300" }, { amount: 100, ibanLast4: "0000" }),
  confirmMatches({ amount: 100, iban: "NL91ABNA0417164300" }, {}),
], [true, false, false, false]);

if (failed) { console.error(`${failed} failed`); process.exit(1); }
