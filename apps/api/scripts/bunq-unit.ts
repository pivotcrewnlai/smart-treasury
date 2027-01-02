// Key/environment guard and draft body. Run: npm -w apps/api run test:bunq
import { bunqProblem, draftBody } from "../src/services/bunq.js";
let failed = 0;
const t = (n: string, ok: boolean) => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}`); if (!ok) failed++; };
t("no key is not usable", !!bunqProblem({ key: "", env: "sandbox", allowProduction: "false" }));
t("sandbox key on sandbox is fine", bunqProblem({ key: "sandbox_abc", env: "sandbox", allowProduction: "false" }) === null);
t("real-looking key on sandbox is refused", /real-account/.test(bunqProblem({ key: "abc123", env: "sandbox", allowProduction: "false" }) ?? ""));
t("real key on production is refused without the extra switch", /BUNQ_ALLOW_PRODUCTION/.test(bunqProblem({ key: "abc123", env: "production", allowProduction: "false" }) ?? ""));
t("real key on production works only with the extra switch", bunqProblem({ key: "abc123", env: "production", allowProduction: "true" }) === null);
t("sandbox key on production is refused", !!bunqProblem({ key: "sandbox_abc", env: "production", allowProduction: "true" }));
const b = draftBody({ iban: "NL91ABNA0417164300", name: "Landlord", amount: 90, currency: "EUR", description: "Rent" });
t("draft body has one entry and one required accept", b.number_of_required_accepts === 1 && b.entries.length === 1 && b.entries[0]!.amount.value === "90.00" && b.entries[0]!.counterparty_alias.type === "IBAN");
process.exit(failed ? 1 : 0);
