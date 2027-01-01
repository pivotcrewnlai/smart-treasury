-- Payee details for copying a payment by hand. Purely additive: new nullable columns, no existing data touched.
-- Filled at the next sync (the bank's creditor account and reference, when it provides them) or typed in by the user.
ALTER TABLE transactions    ADD COLUMN IF NOT EXISTS payee_iban text, ADD COLUMN IF NOT EXISTS payee_reference text;
ALTER TABLE recurring_streams ADD COLUMN IF NOT EXISTS payee_iban text, ADD COLUMN IF NOT EXISTS payee_reference text;
ALTER TABLE bill_overrides  ADD COLUMN IF NOT EXISTS payee_iban text, ADD COLUMN IF NOT EXISTS payee_reference text;
