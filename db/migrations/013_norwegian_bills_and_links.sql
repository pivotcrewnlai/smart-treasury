-- Bills on a NOK account keep their amounts in NOK next to the converted ones, so the amount to pay is the one on the invoice.
-- Additive: nullable columns, filled by the next bank sync; until then those bills show as before.
ALTER TABLE recurring_streams
  ADD COLUMN IF NOT EXISTS native_currency    text,
  ADD COLUMN IF NOT EXISTS native_amount      numeric(16,2),
  ADD COLUMN IF NOT EXISTS native_last_amount numeric(16,2);
-- A bill can also be paid through a payment link (Tikkie, bunq.me, iDEAL). Only widens the allowed values; the link itself is never stored.
ALTER TABLE payment_drafts DROP CONSTRAINT IF EXISTS payment_drafts_method_check;
ALTER TABLE payment_drafts ADD CONSTRAINT payment_drafts_method_check CHECK (method IN ('qr','copy','bunq_draft','link'));
