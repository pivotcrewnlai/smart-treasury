// Pure checks of reading a pasted Norwegian invoice (no browser, no network). Run: npm -w apps/web run test:payinput
const { parseNorwegian } = await import("../src/payInputNo");

let failed = 0;
const eq = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`);
  if (!ok) failed++;
};
const P = (s: string) => parseNorwegian(s);
const core = (s: string) => { const r = P(s); return [r.name, r.iban, r.amount, r.reference]; };
const IBAN = "NO9386011117947", KID = "123456701123453";

eq("eFaktura lines", core("Mottaker: Hafslund Strøm AS\nKontonummer: 8601.11.17947\nKID: 123456701123453\nForfallsdato: 15.01.2027\nBeløp å betale: kr 1 234,50"), ["Hafslund Strøm AS", IBAN, 1234.5, KID]);
eq("all on one line", core("Betales til Telenor Norge AS Kontonr. 86011117947 KID 1234 5670 1123 453 Beløp NOK 549,00"), ["Telenor Norge AS", IBAN, 549, KID]);
eq("values under their labels", core("Kontonummer\n8601 11 17947\nKID\n123456701123453\nBeløp\n1 200,00"), [null, IBAN, 1200, KID]);
eq("a Norwegian IBAN, also next to the same account number", [P("IBAN NO93 8601 1117 947").iban, P("IBAN: NO9386011117947 Kontonummer: 8601.11.17947").iban], [IBAN, IBAN]);

// Amounts
eq("amount styles", ["kr 1 234,50", "1.234,50 kr", "NOK 1234.50", "kr. 499,-", "12 345 kr", "kr 1\u00a0200,00", "kr 1\u202f200,00"].map((a) => P(`${a} KID ${KID}`).amount), [1234.5, 1234.5, 1234.5, 499, 12345, 1200, 1200]);
eq("the due date is not the amount", P("Å betale innen 15.01.2027: kr 500,00").amount, 500);
eq("total wins over the parts", P("Beløp eks. mva kr 800,00\nMVA kr 200,00\nDelsum kr 800,00\nÅ betale kr 1 000,00").amount, 1000);
eq("decomposed letters (å as two characters)", P("Å betale kr 750,00\nTidligere kr 20,00".normalize("NFD")).amount, 750);
eq("two amounts and no total: left empty with a note", [P(`kr 10,00 og kr 20,00 KID ${KID}`).amount, P(`kr 10,00 og kr 20,00 KID ${KID}`).notes.length], [null, 1]);
eq("amounts in another currency are not taken as kroner", [P(`Beløp € 100,00 KID ${KID}`).amount, P(`Beløp 100,00 EUR KID ${KID}`).amount], [null, null]);
eq("the KID or account is never read as the amount", P(`KID ${KID} Kontonummer 8601.11.17947`).amount, null);

// KID
eq("KID label styles", ["KID-nummer: ", "KID nr. ", "Kid ", "KID/"].map((l) => P(l + KID).reference), [KID, KID, KID, KID]);
eq("KID ending in a hyphen keeps it", P("KID: 1236-").reference, "1236-");
eq("KID directly followed by the amount", [core(`KID ${KID} 1200,00 kr`)[3], core(`KID ${KID} 8601.11.17947`)[3]], [KID, KID]);
eq("a mistyped KID is passed on whole, never shortened to a part that fits", P("KID 1234 5670 1123 450").reference, "123456701123450");
eq("two different KIDs: no guess", [P(`KID ${KID}\nKID 18`).reference, P(`kr 10 KID ${KID}\nKID 18`).notes.length], [null, 1]);
eq("invoice number when there is no KID, labelled so it is not taken for one", P("Kontonummer 8601.11.17947\nFakturanummer: 10023").reference, "Faktura 10023");
eq("message when there is no KID", P("Kontonummer 8601.11.17947\nMelding: Husleie januar").reference, "Husleie januar");

// Accounts
eq("account with a wrong check digit is refused", P("Kontonummer 8601.11.17948 kr 10").error !== null, true);
eq("two different accounts: no guess", P("Kontonummer 8601.11.17947 eller konto 1234.56.78903").error !== null, true);
eq("your own account (fra konto) is not the payee's", P("Fra konto: 1234.56.78903\nTil konto: 8601.11.17947").iban, IBAN);
eq("grouped account without a label", P("8601.11.17947 kr 10").iban, IBAN);
eq("eleven bare digits without a label may be a national identity number: not used", P("Kunde 86011117947 kr 10").iban, null);

// Saying what could not be read
eq("a credit note is not an amount to pay", ["Beløp: -250,00 kr", "Å betale kr -250,00", "Sum \u2212250,00 kr"].map((a) => P(`${a} Konto: 8601.11.17947`).amount), [null, null, null]);
eq("KID in brackets", P(`Kundeidentifikasjon (KID) ${KID}`).reference, KID);
const columns = P(`Kontonummer KID Beløp\n8601.11.17947 ${KID} 1 845,32`);
eq("a table it cannot read: says the KID and amount are missing", [columns.iban, columns.reference, columns.amount, columns.notes.map((n) => /KID/.test(n))], [IBAN, null, null, [false, true]]);
const t0 = Date.now();
eq("a huge paste is refused at once", [/too long/.test(P("KID 1 2 3 ".repeat(20000)).error ?? ""), Date.now() - t0 < 1000], [true, true]);
const t1 = Date.now(); P("1 ".repeat(4900)); P("KID 1 ".repeat(1600)); P("beløp ".repeat(1600));
eq("the longest accepted paste is read quickly", Date.now() - t1 < 1000, true);

// What does not belong here
eq("SEPA code on a NOK bill is refused", /euro/i.test(P("BCD\n002\n1\nSCT\n\nX\nNL91ABNA0417164300\nEUR1.00").error ?? ""), true);
eq("nothing useful", [P("hei").error !== null, P("  ").error !== null], [true, true]);

if (failed) { console.error(`${failed} failed`); process.exit(1); }
console.log("all passed");
