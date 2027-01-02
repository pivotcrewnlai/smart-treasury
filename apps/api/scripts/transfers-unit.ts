// Pure checks of own-account transfer pairing. Run: npm -w apps/api run test:transfers
const { pairTransfers, brandOf, BANK_COSTS } = await import("../src/services/transferPairs.js");
const { categorize } = await import("../src/services/categorize.js");
let failed = 0;
const eq = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`);
  if (!ok) failed++;
};
const t = (id: string, accountId: string, amount: number, date: string, extra: object = {}) =>
  ({ id, accountId, amount, date, currency: "EUR", originalAmount: null, originalCurrency: null, ...extra });

eq("EUR out of bunq, EUR in to Revolut, same day", pairTransfers([t("a", "bunq", 100, "2027-01-01"), t("b", "rev", -100, "2027-01-01")]), [["a", "b"]]);
eq("arrives two days later", pairTransfers([t("a", "bunq", 100, "2027-01-01"), t("b", "rev", -100, "2027-01-03")]), [["a", "b"]]);
eq("five days apart is still a pair", pairTransfers([t("a", "bunq", 100, "2027-01-01"), t("b", "rev", -100, "2027-01-06")]), [["a", "b"]]);
eq("a week apart is not a pair", pairTransfers([t("a", "bunq", 100, "2027-01-01"), t("b", "rev", -100, "2027-01-09")]), []);
eq("NOK out, EUR in, 2.5% card margin is a pair", pairTransfers([
  t("a", "dnb", 97.5, "2027-01-01", { originalAmount: 1120, originalCurrency: "NOK" }), t("b", "rev", -100, "2027-01-02")]), [["a", "b"]]);
eq("a cent off in the same currency is not a pair", pairTransfers([t("a", "bunq", 100, "2027-01-01"), t("b", "rev", -100.01, "2027-01-01")]), []);
eq("same account is never a pair", pairTransfers([t("a", "bunq", 100, "2027-01-01"), t("b", "bunq", -100, "2027-01-01")]), []);
eq("two outgoing never pair", pairTransfers([t("a", "bunq", 100, "2027-01-01"), t("b", "rev", 100, "2027-01-01")]), []);
// DNB pays NOK 1,150 -> Revolut receives EUR 100 (both shown in EUR: 99.6 out, 100 in).
eq("NOK out, EUR in, rate wobble", pairTransfers([
  t("a", "dnb", 99.6, "2027-01-01", { currency: "EUR", originalAmount: 1150, originalCurrency: "NOK" }), t("b", "rev", -100, "2027-01-02")]), [["a", "b"]]);
eq("NOK out, EUR in, 10% apart is not a pair", pairTransfers([
  t("a", "dnb", 90, "2027-01-01", { originalAmount: 1036, originalCurrency: "NOK" }), t("b", "rev", -100, "2027-01-02")]), []);
eq("each booking used once, closest date wins", pairTransfers([
  t("a", "bunq", 50, "2027-01-02"), t("b1", "rev", -50, "2027-01-04"), t("b2", "rev", -50, "2027-01-02")]), [["a", "b2"]]);
eq("two equal top-ups pair one to one", pairTransfers([
  t("a1", "dnb", 50, "2027-01-01"), t("a2", "dnb", 50, "2027-01-08"), t("b1", "rev", -50, "2027-01-01"), t("b2", "rev", -50, "2027-01-08")]),
  [["a1", "b1"], ["a2", "b2"]]);
eq("brand of Revolut Bank UAB", brandOf("Revolut Bank UAB"), "revolut");
eq("brand of bunq", brandOf("bunq"), "bunq");
eq("no brand for null", brandOf(null), null);
eq("a bank fee is a cost", BANK_COSTS.test("revolut plan fee"), true);
eq("a plain top-up is not a cost", BANK_COSTS.test("revolut top-up"), false);
eq("currency exchange out is an internal transfer", categorize("Exchanged to EUR", false), { primary: "TRANSFER_OUT", transfer: true });
eq("currency exchange in is an internal transfer", categorize("Exchanged to NOK", true), { primary: "TRANSFER_IN", transfer: true });
eq("spare-change round-ups are internal savings", categorize("Revpoints Spare Change", false), { primary: "TRANSFER_OUT", transfer: true });
eq("moves to an own portfolio are transfers", categorize("To Robo portfolio", false), { primary: "TRANSFER_OUT", transfer: true });
eq("bank corrections are neither income nor spending", categorize("Kontoregulering, Lønn", true), { primary: "TRANSFER_IN", transfer: true });
eq("a salary credit is still income", categorize("Overføring Innland, Acme salary", true), { primary: "INCOME", transfer: false });
eq("an ordinary merchant refund is not an own-account transfer", categorize("Refund from Uber", true), { primary: "INCOME", transfer: false });
if (failed) { console.error(`${failed} failed`); process.exit(1); }
