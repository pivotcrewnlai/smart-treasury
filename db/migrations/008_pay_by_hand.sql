-- Paying a bill by hand (QR code or copied details) is logged in the same table as other payment attempts, so there is one history.
-- Nothing is sent by the app for these rows: status 'shown' means the details were shown/copied, 'paid' means the bank sync saw the payment
-- (or the user said so). Changes only the payment tables added in 007; no existing data is updated.
ALTER TABLE payment_drafts ALTER COLUMN payee_id DROP NOT NULL;       -- hand payments do not need a saved payee
ALTER TABLE payment_drafts
  ADD COLUMN IF NOT EXISTS bill_key       text,                        -- which bill (stream id or manual:<uuid>)
  ADD COLUMN IF NOT EXISTS method         text CHECK (method IN ('qr','copy','bunq_draft')),
  ADD COLUMN IF NOT EXISTS payee_name     text,
  ADD COLUMN IF NOT EXISTS payee_iban     text,
  ADD COLUMN IF NOT EXISTS matched_txn_id uuid REFERENCES transactions(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS matched_at     timestamptz,
  ADD COLUMN IF NOT EXISTS matched_by     text;                        -- iban | reference | name | manual
ALTER TABLE payment_drafts DROP CONSTRAINT IF EXISTS payment_drafts_status_check;
ALTER TABLE payment_drafts ADD CONSTRAINT payment_drafts_status_check
  CHECK (status IN ('prepared','cancelled','expired','confirmed','sent','failed','shown','paid'));
CREATE INDEX IF NOT EXISTS payment_drafts_open_idx ON payment_drafts(user_id, created_at DESC) WHERE status = 'shown';
