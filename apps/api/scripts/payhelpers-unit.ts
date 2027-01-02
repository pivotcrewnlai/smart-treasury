// Pure checks of the pay-by-hand helpers (KID, Norwegian account, EPC QR payload, paid matching). Run: npm -w apps/api run test:payhelpers
import { kidHint } from "../src/lib/kid.js";
import { payLink } from "../src/lib/payLink.js";
import { extractKid, ibanFromNoAccount, pickPayeeBooking, epcPayload, findMatch, formatNoAccount, kidCheck, mod10Check, mod11Check, noAccountFromIban, noAccountValid, type OpenOrder, type SeenTxn } from "../src/services/payHelpers.js";

let failed = 0;
const eq = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`);
  if (!ok) failed++;
};

// KID: published test vector, base 12345670112345 -> MOD10 3, MOD11 8
eq("MOD10 test vector", mod10Check("12345670112345"), 3);
eq("MOD11 test vector", mod11Check("12345670112345"), 8);
eq("KID valid by MOD10", kidCheck("123456701123453"), { ok: true, method: "MOD10", normalized: "123456701123453", note: "Valid KID (MOD10)." });
eq("KID valid by MOD11 (with spaces)", kidCheck("1234 5670 1123 458").method, "MOD11");
eq("KID with wrong last digit is a warning, not ok", kidCheck("123456701123450").ok, false);
eq("one digit is no KID", kidCheck("1").normalized, null);
eq("two-digit KID (1 -> 2 -> check 8)", kidCheck("18"), { ok: true, method: "MOD10", normalized: "18", note: "Valid KID (MOD10)." });
eq("two-digit KID by MOD11 (1 x 2, 11 - 2 = 9)", kidCheck("19").method, "MOD11");
eq("25 digits is the longest", [kidCheck("0".repeat(23) + "18").ok, kidCheck("0".repeat(24) + "18").normalized], [true, null]);
eq("short labelled KID is found", extractKid("Faktura, KID: 18"), "18");
eq("KID with letters", kidCheck("12A456").ok, false);
eq("KID longer than 25", kidCheck("1".repeat(26)).normalized, null);
eq("MOD11 remainder 10 has no digit", mod11Check("6"), null); // 6 x 2 = 12, rest 1, 11 - 1 = 10
eq("KID ending in a hyphen is a valid MOD11 KID, and the hyphen is kept (1236: 12+9+8+5=34, rest 1, value 10)", kidCheck("1236-"), { ok: true, method: "MOD11", normalized: "1236-", note: "Valid KID (MOD11)." });
eq("a hyphen where a digit belongs is refused", kidCheck("12345670112345-").ok, false);
eq("single wrong digit is caught", kidCheck("123456701123463").ok, false);
eq("KID from a labelled text", extractKid("Fjordkraft KID: 123456701123453 Faktura 88"), "123456701123453");
eq("spaced KID at the end of a text", extractKid("KID 1234 5670 1123 453"), "123456701123453");
eq("bare KID", extractKid("1234 5670 1123 453"), "123456701123453");
eq("a message without a KID", extractKid("Husleie januar 2027"), null);

// While typing a reference on a NOK bill
eq("hint: valid", kidHint("1234 5670 1123 453"), { ok: true, text: "Valid KID (MOD10)." });
eq("hint: no checksum fits", kidHint("123456701123450")?.ok, false);
eq("hint: too long", kidHint("1".repeat(26)), { ok: false, text: "A KID is 2 to 25 digits." });
eq("hint: labelled", kidHint("KID 123456701123458"), { ok: true, text: "Valid KID (MOD11)." });
eq("hint: a plain message or nothing gets none", [kidHint("Husleie januar 2027"), kidHint("")], [null, null]);

eq("server accepts the three link providers", ["https://tikkie.me/pay/a", "https://bunq.me/x", "https://tx.ideal.nl/2/abc"].map((u) => payLink(u)?.provider), ["Tikkie", "bunq.me", "iDEAL"]);
eq("server refuses look-alikes, http, scripts, non-text and very long links", ["https://tikkie.me.evil.com/a", "http://tikkie.me/a", "javascript:alert(1)", 5, null, "https://tikkie.me/" + "a".repeat(600)].map((u) => payLink(u)), [null, null, null, null, null, null]);

// Norwegian account number: 1234567890 + check 3
eq("account valid", noAccountValid("12345678903"), true);
eq("account with dots valid", noAccountValid("1234.56.78903"), true);
eq("account wrong check", noAccountValid("12345678904"), false);
eq("account wrong length", noAccountValid("1234567890"), false);
eq("account formatted", formatNoAccount("12345678903"), "1234.56.78903");
eq("account format rejects short", formatNoAccount("123"), null);
eq("account from Norwegian IBAN", noAccountFromIban("NO93 8601 1117 947"), "86011117947");
eq("account from non-NO IBAN", noAccountFromIban("NL91ABNA0417164300"), null);

eq("account number to IBAN and back", [ibanFromNoAccount("8601.11.17947"), noAccountFromIban(ibanFromNoAccount("8601.11.17947"))], ["NO9386011117947", "86011117947"]);
eq("account with a wrong check digit gives no IBAN", ibanFromNoAccount("86011117948"), null);

// EPC QR payload
const p = epcPayload({ name: "Landlord BV", iban: "nl91 abna 0417 1643 00", amount: 850, currency: "EUR", reference: "Rent Jan" });
eq("EPC payload", p, "BCD\n002\n1\nSCT\n\nLandlord BV\nNL91ABNA0417164300\nEUR850.00\n\n\nRent Jan");
eq("EPC starts with service tag", p?.split("\n").slice(0, 4), ["BCD", "002", "1", "SCT"]);
eq("EPC refuses NOK", epcPayload({ name: "X", iban: "NL91ABNA0417164300", amount: 1, currency: "NOK" }), null);
eq("EPC refuses bad IBAN", epcPayload({ name: "X", iban: "NL91ABNA0417164301", amount: 1, currency: "EUR" }), null);
eq("EPC refuses zero and 3 decimals", [0, 1.234].map((a) => epcPayload({ name: "X", iban: "NL91ABNA0417164300", amount: a, currency: "EUR" })), [null, null]);
eq("EPC cuts long names and newlines", epcPayload({ name: "A".repeat(90) + "\nB", iban: "NL91ABNA0417164300", amount: 1, currency: "EUR" })?.split("\n")[5]?.length, 70);

// matching
const order: OpenOrder = { id: "o1", amount: 850, currency: "EUR", payeeIban: "NL91ABNA0417164300", payeeName: "Landlord BV", reference: "Rent Jan", createdAt: new Date("2027-01-10T10:00:00Z") };
const t = (o: Partial<SeenTxn>): SeenTxn => ({ id: "t1", date: "2027-01-12", amount: 850, baseCurrency: "EUR", originalAmount: null, originalCurrency: null, payeeIban: null, payeeReference: null, name: "Other", ...o });
eq("match by IBAN", findMatch(order, [t({ payeeIban: "NL91 ABNA 0417 1643 00" })])?.by, "iban");
eq("match by reference", findMatch(order, [t({ payeeReference: "rent jan 2027" })])?.by, "reference");
eq("match by name", findMatch(order, [t({ name: "Landlord BV" })])?.by, "name");
eq("wrong amount does not match", findMatch(order, [t({ amount: 849.99, payeeIban: order.payeeIban })]), null);
eq("payment before the order (2 days) does not match", findMatch(order, [t({ date: "2027-01-07", payeeIban: order.payeeIban })]), null);
eq("payment 15 days later does not match", findMatch(order, [t({ date: "2027-01-26", payeeIban: order.payeeIban })]), null);
eq("payment the day before counts", findMatch(order, [t({ date: "2027-01-09", payeeIban: order.payeeIban })])?.by, "iban");
eq("unknown payee does not match", findMatch(order, [t({})]), null);
const nok: OpenOrder = { ...order, amount: 1200, currency: "NOK", payeeIban: null, reference: "1234567011234 53" };
eq("NOK order matches the original amount of a converted payment", findMatch({ ...nok, payeeName: "Fjordkraft" }, [t({ amount: 103.5, originalAmount: 1200, originalCurrency: "NOK", name: "Fjordkraft AS" })])?.by, "name");
eq("NOK order does not match a same-number EUR payment", findMatch({ ...nok, payeeName: "Fjordkraft" }, [t({ amount: 1200, name: "Fjordkraft AS" })]), null);

// Payment links go through a processor, so the bank shows neither the payee's account nor name.
const link: OpenOrder = { ...order, method: "link" };
const tik = t({ name: "ABN AMRO inzake Tikkie", isTransfer: true });
eq("a Tikkie payment settles a link order, even though Tikkies are filed as transfers", findMatch(link, [tik])?.by, "link");
eq("an iDEAL payment settles a link order", findMatch(link, [t({ name: "Stichting Mollie", bankCode: "iDEAL" })])?.by, "link");
eq("the same Tikkie never settles a copied-details order", findMatch(order, [tik]), null);
eq("two possible payments: no guess", findMatch(link, [tik, { ...tik, id: "t2" }]), null);
eq("an unrelated payment of the same amount does not settle a link order", findMatch(link, [t({ name: "IKEA" })]), null);
eq("a move between own accounts does not settle it", findMatch(link, [t({ name: "To savings", bankCode: "iDEAL", isTransfer: true })]), null);

// payee IBAN of a recurring bill: only from bookings of the usual amount
const bk = (amount: number, iban: string | null) => ({ amount, payee_iban: iban });
eq("IBAN from a 0.01 iDEAL check is not used for a 4.99 bill", pickPayeeBooking([bk(0.01, "NL58CITI2032329913"), bk(4.99, null)], 4.99), null);
eq("IBAN from a booking of the usual amount is used", pickPayeeBooking([bk(4.99, "NL91ABNA0417164300"), bk(0.01, "NL58CITI2032329913")], 4.99)?.payee_iban, "NL91ABNA0417164300");
eq("small price drift within 5% still counts", pickPayeeBooking([bk(10.3, "NL91ABNA0417164300")], 10)?.payee_iban, "NL91ABNA0417164300");
eq("10% away does not count", pickPayeeBooking([bk(11, "NL91ABNA0417164300")], 10), null);
eq("latest matching booking wins", pickPayeeBooking([bk(10, "NL91ABNA0417164300"), bk(10, "DE89370400440532013000")], 10)?.payee_iban, "DE89370400440532013000");

if (failed) { console.error(`${failed} failed`); process.exit(1); }
console.log("all passed");
