-- Price increases: the latest payment against the median of the three before it, in the currency the bank booked (so an exchange-rate move is
-- not a price change). Additive: nullable columns, recomputed from history at the next bank sync.
ALTER TABLE recurring_streams
  ADD COLUMN IF NOT EXISTS price_prior    numeric(16,2),
  ADD COLUMN IF NOT EXISTS price_latest   numeric(16,2),
  ADD COLUMN IF NOT EXISTS price_currency text,
  ADD COLUMN IF NOT EXISTS price_since    date;             -- first payment at the higher price; NULL when the price did not rise
-- A payment link that was opened is kept on that payment, so it can be opened again until the bank shows it as paid.
ALTER TABLE payment_drafts ADD COLUMN IF NOT EXISTS payment_link text;
-- Only widens the allowed values; no existing row is changed.
ALTER TABLE payment_drafts DROP CONSTRAINT IF EXISTS payment_drafts_status_check;
ALTER TABLE payment_drafts ADD CONSTRAINT payment_drafts_status_check
  CHECK (status IN ('prepared','cancelled','expired','confirmed','sent','failed','shown','awaiting_approval','paid'));
