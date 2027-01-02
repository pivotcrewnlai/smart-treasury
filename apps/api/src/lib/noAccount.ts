/** Norwegian account number checks. Pure and without imports: the web app uses this file too. */

const digitsOnly = (s: string) => s.replace(/[\s.\-]/g, "");

/** Norwegian account number: 11 digits, the last is a MOD11 check (weights 5,4,3,2,7,6,5,4,3,2 on the first ten). */
export function noAccountValid(input: unknown): boolean {
  if (typeof input !== "string") return false;
  const n = digitsOnly(input);
  if (!/^\d{11}$/.test(n)) return false;
  const w = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const sum = w.reduce((a, x, i) => a + x * Number(n[i]), 0);
  const c = 11 - (sum % 11);
  return (c === 11 ? 0 : c) === Number(n[10]) && c !== 10;
}

/** The IBAN of a Norwegian account number, since invoices there print only the 11 digits. Null when the number's check digit fails. */
export function ibanFromNoAccount(input: unknown): string | null {
  if (!noAccountValid(input)) return null;
  const n = digitsOnly(input as string);
  return `NO${String(98n - (BigInt(`${n}232400`) % 97n)).padStart(2, "0")}${n}`; // N=23, O=24, check digits 00
}
