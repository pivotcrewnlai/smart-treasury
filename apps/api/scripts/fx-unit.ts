// Pure checks of the currency math and normalization rules (no database, no network). Run: npm -w apps/api run test:fx
process.env.DATABASE_URL ??= "postgres://unused";
process.env.TOKEN_ENC_KEYS ??= "k1:unused";
process.env.JWT_SECRET ??= "x".repeat(32);
const { convert, invert, normalize, toBase } = await import("../src/lib/fx.js");
const { categorize } = await import("../src/services/categorize.js");

let failed = 0;
const eq = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`);
  if (!ok) failed++;
};
const stub = (rate: string | Error) => async () => { if (rate instanceof Error) throw rate; return rate; };

eq("half-up rounding", convert("10.05", "0.9"), "9.05");
eq("no float drift (0.1+0.2 style)", convert("0.30", "1.00000000"), "0.30");
eq("negative amounts round away from zero", convert("-10.05", "0.9"), "-9.05");
eq("large amount exact", convert("123456789.99", "0.93659"), "115628394.94");
eq("invert", invert("0.9"), "1.11111111");
eq("rejects non-decimals", await Promise.resolve().then(() => convert("abc", "1")).catch(() => "threw"), "threw");

const n = (a: string, c: string, bank: Parameters<typeof normalize>[3], look: Parameters<typeof normalize>[5]) => normalize(a, c, "2026-12-28", bank, "EUR", look);
eq("already in EUR: untouched, no lookup", (await n("-5.10", "EUR", null, stub(new Error("must not be called")))).fx_source, "native");
eq("ECB rate used", (await n("100.00", "USD", null, stub("0.93659000"))).amount, "93.66");
eq("bank rate with unit currency = original", (await n("50.00", "GBP", { unit_currency: "GBP", exchange_rate: "1.15" }, stub("1.17000000"))).fx_source, "bank_provided");
eq("bank rate quoted the other way is inverted", (await n("100.00", "USD", { unit_currency: "EUR", exchange_rate: "1.0753" }, stub("0.93000000"))).fx_source, "bank_provided");
eq("bank rate far from the ECB rate is rejected", (await n("100.00", "SEK", { unit_currency: "SEK", exchange_rate: "1.15" }, stub("0.09000000"))).fx_source, "ecb_historical");
eq("bank rate for an unrelated currency is ignored", (await n("100.00", "USD", { unit_currency: "JPY", exchange_rate: "0.006" }, stub("0.9"))).fx_source, "ecb_historical");
eq("bank rate still used when the rate service is down", (await n("50.00", "GBP", { unit_currency: "GBP", exchange_rate: "1.15" }, stub(new Error("down")))).amount, "57.50");
const p = await n("-20.00", "CHF", null, stub(new Error("down")));
eq("no rate at all -> pending, original figures kept", [p.fx_source, p.amount, p.currency, p.original_amount, p.fx_rate], ["pending", "-20.00", "CHF", "-20.00", null]);
eq("sign preserved on conversion", (await n("-100.00", "USD", null, stub("0.9"))).amount, "-90.00");

// balances to reporting currency, and Norwegian transfer/category terms
eq("EUR balance unchanged", await toBase(100, "EUR", stub("1")), "100.00");
eq("NOK balance converted", await toBase(1000, "NOK", stub("0.085")), "85.00");
eq("no rate -> null, never a guess", await toBase(1000, "NOK", stub(new Error("down"))), null);
eq("NO own-account transfer excluded", categorize("Overføring til egen konto", false).transfer, true);
eq("NO savings transfer excluded", categorize("Til sparekonto", false).transfer, true);
eq("Rema 1000 is groceries", categorize("REMA 1000 GRUNERLOKKA", false).primary, "GROCERIES");
eq("credit from an unknown payer is income", categorize("Acme BV invoice 2027-01", true).primary, "INCOME");
eq("credit from a shop (refund) is not a shop category", categorize("bol.com terugbetaling", true).primary, "INCOME");
eq("own-account credit stays a transfer", categorize("Overboeking eigen rekening", true).primary, "TRANSFER_IN");
eq("debit with salary word is not income", categorize("salaris advance repayment", false).primary, null);
eq("Vipps payment is not a transfer", categorize("Vipps kafe", false).transfer, false);

console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED");
process.exit(failed ? 1 : 0);
