-- How a booking was made (card, direct debit, standing order, transfer), read from the bank's transaction code and text at sync.
-- Purely additive: new nullable columns. Old rows get a value the next time the sync re-reads them; the app also falls back to the booking's text.
ALTER TABLE transactions      ADD COLUMN IF NOT EXISTS pay_kind text CHECK (pay_kind IN ('card','direct_debit','standing_order','transfer')),
                              ADD COLUMN IF NOT EXISTS bank_code text;     -- the bank's own description/code, kept to show "why"
ALTER TABLE recurring_streams ADD COLUMN IF NOT EXISTS pay_kind text CHECK (pay_kind IN ('card','direct_debit','standing_order','transfer'));
