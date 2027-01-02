// Pure checks of reading a pasted invoice or payment link (no browser, no network). Run: npm -w apps/web run test:payinput
const { parsePayInput, validIban, applyPaste } = await import("../src/payInput");

let failed = 0;
const eq = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`);
  if (!ok) failed++;
};
const P = (s: string) => parsePayInput(s);
const core = (s: string) => { const r = P(s); return [r.name, r.iban, r.amount, r.reference]; };
const IBAN = "NL91ABNA0417164300";

eq("Dutch IBAN", validIban("nl91 abna 0417 1643 00"), IBAN);
eq("IBAN typo", validIban("NL91ABNA0417164301"), null);
eq("Dutch IBAN of the wrong length", validIban("NL91ABNA041716430"), null);

// SEPA (EPC) QR text
const epc = (o: Record<number, string> = {}) => { const l = ["BCD", "002", "1", "SCT", "", "Landlord BV", IBAN, "EUR850.00", "", "", "Rent Jan"]; for (const k in o) l[k] = o[k]!; return l.join("\n"); };
eq("EPC code", core(epc()), ["Landlord BV", IBAN, 850, "Rent Jan"]);
eq("EPC with Windows line ends", core(epc().replace(/\n/g, "\r\n")), ["Landlord BV", IBAN, 850, "Rent Jan"]);
eq("EPC structured reference", core(epc({ 9: "RF18539007547034", 10: "" }))[3], "RF18539007547034");
eq("EPC without an amount", core(epc({ 7: "" })), ["Landlord BV", IBAN, null, "Rent Jan"]);
eq("EPC with a bad IBAN is refused whole", [P(epc({ 6: "NL91ABNA0417164301" })).error !== null, P(epc({ 6: "NL91ABNA0417164301" })).name], [true, null]);
eq("EPC with a bad amount is refused", P(epc({ 7: "EUR0.00" })).error !== null, true);
eq("EPC in another currency is refused", P(epc({ 7: "USD10.00" })).error !== null, true);
eq("EPC of another kind is refused", P(epc({ 3: "XXX" })).error !== null, true);
eq("EPC that lost its line breaks is refused, not half-read", P(epc().replace(/\n/g, " ")).error !== null, true);

// Invoice text
eq("invoice lines", core("Ten name van: Vattenfall Klantenservice N.V.\nIBAN: NL91 ABNA 0417 1643 00\nTe betalen: € 1.234,56\nBetalingskenmerk: 1234 5678 9012 3456"),
  ["Vattenfall Klantenservice N.V.", IBAN, 1234.56, "1234 5678 9012 3456"]);
eq("all on one line", core("NL91ABNA0417164300 t.n.v. Waternet € 85,50 o.v.v. kenmerk 2027-0012"), ["Waternet", IBAN, 85.5, "2027-0012"]);
eq("total wins over the other amounts", core(`Subtotaal excl. btw € 100,00\nBtw € 21,00\nTotaal incl. btw € 121,00\n${IBAN}`)[2], 121);
eq("two amounts and no total: left empty with a note", [core(`€ 10,00 en € 20,00 ${IBAN}`)[2], P(`€ 10,00 en € 20,00 ${IBAN}`).notes.length], [null, 1]);
eq("amount styles", ["EUR 25", "€ 25,-", "€1.250", "€ 1,250.00", "12,5 euro", "1250.00 EUR"].map((a) => P(`${IBAN} ${a}`).amount), [25, 25, 1250, 1250, 12.5, 1250]);
eq("zero is not an amount", P(`${IBAN} € 0,00`).amount, null);
eq("betalingskenmerk wins over the invoice number", core(`Factuurnummer: F-77\nBetalingskenmerk 9001 2002\n${IBAN}`)[3], "9001 2002");
eq("invoice number when there is nothing else", core(`Factuurnummer: F-77\n${IBAN}`)[3], "F-77");
eq("two different IBANs: no guess", P(`${IBAN} of NL20INGB0001234567`).error !== null, true);
eq("the same IBAN twice is fine", P(`${IBAN}\nNL91 ABNA 0417 1643 00`).iban, IBAN);
eq("mistyped IBAN is an error, not ignored", P("NL91ABNA0417164301 € 10").error !== null, true);
eq("nothing useful", [P("hello").error !== null, P("  ").error !== null], [true, true]);

// Links
const L = (s: string) => { const r = P(s); return r.link && [r.link.provider, r.link.url]; };
eq("Tikkie", L("https://tikkie.me/pay/abc123"), ["Tikkie", "https://tikkie.me/pay/abc123"]);
eq("Tikkie in a message, with the full stop left out", L("Betaal je me terug? https://tikkie.me/pay/abc123."), ["Tikkie", "https://tikkie.me/pay/abc123"]);
eq("bunq.me without https", L("bunq.me/olivier"), ["bunq.me", "https://bunq.me/olivier"]);
eq("iDEAL subdomain", L("https://qrcode.ideal.nl/x?y=1"), ["iDEAL", "https://qrcode.ideal.nl/x?y=1"]);
eq("link plus amount", [P("Tikkie voor € 12,50 https://tikkie.me/pay/a").amount, L("Tikkie voor € 12,50 https://tikkie.me/pay/a")?.[0]], [12.5, "Tikkie"]);
for (const bad of ["https://tikkie.me.evil.com/pay/a", "https://mijntikkie.nl/a", "https://tikkie.me@evil.com/a", "http://tikkie.me/pay/a", "https://tikkie.me:8443/a", "https://evil.com/?u=https://tikkie.me/pay/a", "javascript:alert(1)//tikkie.me/"])
  eq(`refused: ${bad}`, [P(bad).link, P(bad).error !== null], [null, true]);

// Putting it on the bill
const bill = { name: "Landlord BV", amount: 800, iban: "DE89370400440532013000", reference: "Rent Dec" };
eq("pasted details replace the bill's, and a changed account is pointed out", [applyPaste(bill, P(epc())).details, applyPaste(bill, P(epc())).accountChanged], [{ name: "Landlord BV", amount: 850, iban: IBAN, reference: "Rent Jan" }, true]);
eq("same account: no warning", applyPaste({ ...bill, iban: IBAN }, P(epc())).accountChanged, false);
eq("bill had no account: no warning", applyPaste({ ...bill, iban: null }, P(epc())).accountChanged, false);
eq("missing parts stay as they were, but an old reference is not sent to a new invoice", applyPaste(bill, P(IBAN)).details, { name: "Landlord BV", amount: 800, iban: IBAN, reference: null });
eq("a link alone changes nothing", applyPaste(bill, P("https://tikkie.me/pay/a")).details, bill);

if (failed) { console.error(`${failed} failed`); process.exit(1); }
console.log("all passed");
